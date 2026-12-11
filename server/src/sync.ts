import type { Database } from "./db.js";
import { all, tx } from "./db.js";
import type { AmfiNav } from "./ingest/amfi.js";
import { mapLimited, type Market, type QuoteFetcher } from "./ingest/quotes.js";
import { setPriceIfNotOlder } from "./prices.js";
import { materialiseVests, type RsuDeps } from "./rsu.js";

export interface JobStatus {
  at: string;
  updated: number;
  /** Symbols that returned no usable quote. Their previous price is kept. */
  failed: string[];
  /** Set when the whole job could not run (for example the NAV file was unreachable). */
  error: string | null;
}

export interface SyncStatus {
  running: boolean;
  intervalMinutes: number;
  nextRunAt: string | null;
  jobs: { foreign: JobStatus | null; indian: JobStatus | null; mf: JobStatus | null; rsu: JobStatus | null };
}

export interface SyncDeps extends RsuDeps {
  quote: QuoteFetcher;
  fetchNavs: () => Promise<AmfiNav[]>;
}

interface Row { id: number; symbol: string; currency: string }

const now = () => new Date().toISOString();
const MF_MIN_GAP_MS = 6 * 60 * 60 * 1000; // NAVs are published once a day

async function priceViaQuotes(db: Database, deps: SyncDeps, rows: Row[], market: Market, source: string): Promise<JobStatus> {
  const results = await mapLimited(rows, 4, async (r) => {
    const q = await deps.quote(r.symbol, market);
    // A quote in another currency (e.g. pence) must never be read as this instrument's price.
    if (q.currency !== r.currency) throw new Error("Currency mismatch");
    return { id: r.id, q };
  });
  const failed: string[] = [];
  let updated = 0;
  tx(db, () => {
    results.forEach((res, i) => {
      if (res.status === "fulfilled") {
        setPriceIfNotOlder(db, res.value.id, res.value.q.price, res.value.q.date, source);
        updated++;
      } else {
        failed.push(rows[i]!.symbol);
        deps.warn?.("quote failed", { symbol: rows[i]!.symbol, message: (res.reason as Error).message });
      }
    });
  });
  return { at: now(), updated, failed, error: null };
}

const asRows = (r: Record<string, unknown>[]): Row[] =>
  r.map((x) => ({ id: Number(x.id), symbol: String(x.symbol), currency: String(x.currency) }));

export function syncForeignPrices(db: Database, deps: SyncDeps): Promise<JobStatus> {
  const rows = asRows(all(
    db,
    `SELECT i.id, i.symbol, i.currency FROM instruments i
     WHERE i.currency <> 'INR'
       AND (EXISTS (SELECT 1 FROM transactions t WHERE t.instrument_id = i.id)
         OR EXISTS (SELECT 1 FROM rsu_vests r WHERE r.instrument_id = i.id))`,
  ));
  return priceViaQuotes(db, deps, rows, "US", "yahoo");
}

/** NSE-listed stocks and ETFs held in rupees. Works without a Zerodha login. */
export function syncIndianPrices(db: Database, deps: SyncDeps): Promise<JobStatus> {
  const rows = asRows(all(
    db,
    `SELECT i.id, i.symbol, i.currency FROM instruments i
     WHERE i.asset_class = 'EQUITY' AND i.currency = 'INR'
       AND (EXISTS (SELECT 1 FROM transactions t WHERE t.instrument_id = i.id)
         OR EXISTS (SELECT 1 FROM broker_holdings b WHERE b.instrument_id = i.id))`,
  ));
  return priceViaQuotes(db, deps, rows, "NSE", "yahoo");
}

export async function syncMfNavs(db: Database, deps: SyncDeps): Promise<JobStatus> {
  const mfs = all(db, "SELECT id, isin FROM instruments WHERE asset_class IN ('MF_EQUITY','MF_DEBT') AND isin IS NOT NULL");
  if (mfs.length === 0) return { at: now(), updated: 0, failed: [], error: null };
  const navs = await deps.fetchNavs();
  const byIsin = new Map(navs.map((n) => [n.isin, n]));
  let updated = 0;
  tx(db, () => {
    for (const m of mfs) {
      const n = byIsin.get(String(m.isin));
      if (n) { setPriceIfNotOlder(db, Number(m.id), n.nav, n.date, "amfi"); updated++; }
    }
  });
  return { at: now(), updated, failed: [], error: null };
}

/** Adds vested RSUs to Holdings. "failed" lists vests whose price or rate could not be fetched yet. */
export async function syncRsu(db: Database, deps: SyncDeps): Promise<JobStatus> {
  const r = await materialiseVests(db, deps);
  return { at: now(), updated: r.created, failed: r.pending, error: null };
}

export interface SyncService {
  /** Runs every job. Without `force`, the daily NAV job is skipped if it ran recently. */
  runAll(force: boolean): Promise<void>;
  status(): SyncStatus;
  start(): void;
  stop(): void;
}

export function createSyncService(db: Database, deps: SyncDeps, intervalMinutes: number): SyncService {
  const jobs: SyncStatus["jobs"] = { foreign: null, indian: null, mf: null, rsu: null };
  let current: Promise<void> | null = null;
  let timer: NodeJS.Timeout | null = null;
  let first: NodeJS.Timeout | null = null;
  let nextAt: number | null = null;

  /** A failing job reports an error and leaves the others running. */
  const safe = async (name: string, fn: () => Promise<JobStatus>): Promise<JobStatus> => {
    try {
      return await fn();
    } catch (e) {
      deps.warn?.(`${name} refresh failed`, { message: (e as Error).message });
      return { at: now(), updated: 0, failed: [], error: "Could not fetch prices" };
    }
  };

  const runAll = (force: boolean): Promise<void> => {
    if (current) return current; // overlapping runs share one
    current = (async () => {
      try {
        jobs.foreign = await safe("foreign", () => syncForeignPrices(db, deps));
        jobs.indian = await safe("indian", () => syncIndianPrices(db, deps));
        const mf = jobs.mf;
        const fresh = mf && !mf.error && Date.now() - Date.parse(mf.at) < MF_MIN_GAP_MS;
        if (force || !fresh) jobs.mf = await safe("mf", () => syncMfNavs(db, deps));
        jobs.rsu = await safe("rsu", () => syncRsu(db, deps));
      } finally {
        current = null;
      }
    })();
    return current;
  };

  return {
    runAll,
    status: () => ({
      running: current !== null,
      intervalMinutes,
      nextRunAt: nextAt ? new Date(nextAt).toISOString() : null,
      jobs: { ...jobs },
    }),
    start() {
      if (intervalMinutes <= 0 || timer || first) return;
      const ms = intervalMinutes * 60_000;
      const tick = () => { nextAt = Date.now() + ms; void runAll(false); };
      nextAt = Date.now() + 3_000;
      // The repeating timer starts after the first run, so "next run" is always exactly one interval away.
      first = setTimeout(() => {
        tick();
        timer = setInterval(tick, ms);
        timer.unref();
      }, 3_000);
      first.unref();
    },
    stop() {
      if (first) clearTimeout(first);
      if (timer) clearInterval(timer);
      first = timer = null;
      nextAt = null;
    },
  };
}
