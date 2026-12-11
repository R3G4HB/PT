import type { Database } from "./db.js";
import { all, run, tx } from "./db.js";
import { todayIso } from "./domain/fy.js";
import type { LatestRate } from "./ingest/fx.js";
import { mapLimited, type CloseFetcher } from "./ingest/quotes.js";

export interface RsuVest {
  id: number;
  date: string;
  units: number;
  /** Units withheld for tax. Only units minus this arrive in your account. */
  withheld: number;
  /** Price you entered for vest day, if any. */
  fmv: number | null;
  /** Price per share used as cost, in the stock's currency, once the vest is in Holdings. */
  costPrice: number | null;
  vested: boolean;
  /** True once the delivered shares have been added to Holdings. */
  inHoldings: boolean;
}
export interface RsuGrant { label: string; total: number; vested: number; remaining: number; vests: RsuVest[] }
export interface RsuPosition {
  instrumentId: number;
  symbol: string;
  name: string | null;
  currency: string;
  /** Latest price in `currency`, if one has been fetched. */
  price: number | null;
  priceDate: string | null;
  /** INR per 1 unit of `currency`, if known. */
  fx: number | null;
  total: number;
  vested: number;
  remaining: number;
  /** Net units (after withholding) already counted in Holdings. */
  inHoldings: number;
  nextVest: { date: string; units: number } | null;
  grants: RsuGrant[];
}
export interface RsuSummary { asOf: string; positions: RsuPosition[] }

export interface RsuDeps {
  closeOn: CloseFetcher;
  /** INR per 1 unit of `currency` on `date`. */
  fxOn: (currency: string, date: string) => Promise<number>;
  warn?: (message: string, context?: Record<string, unknown>) => void;
}

export const rsuExternalId = (vestId: number) => `rsu:${vestId}`;

/**
 * Turns every vest dated before today into a Buy in Holdings: net units, costed at the
 * market price on vest day (what Indian tax treats as the acquisition cost), converted at
 * that day's exchange rate. A vest with a price you entered uses it. Failed lookups stay
 * pending and are retried on the next run. Safe to run repeatedly.
 */
export async function materialiseVests(db: Database, deps: RsuDeps, asOf = todayIso()): Promise<{ created: number; pending: string[] }> {
  const due = all(
    db,
    `SELECT v.id, v.instrument_id, v.vest_date, v.units, v.withheld, v.fmv, i.symbol, i.currency
     FROM rsu_vests v JOIN instruments i ON i.id = v.instrument_id
     WHERE v.units > v.withheld
       AND (v.vest_date < ? OR (v.vest_date = ? AND v.fmv IS NOT NULL))
       AND NOT EXISTS (SELECT 1 FROM transactions t WHERE t.external_id = 'rsu:' || v.id)
     ORDER BY v.vest_date, v.id`,
    asOf, asOf,
  );
  const results = await mapLimited(due, 4, async (r) => {
    const currency = String(r.currency);
    const date = String(r.vest_date);
    let price: number;
    if (r.fmv != null) price = Number(r.fmv);
    else {
      const q = await deps.closeOn(String(r.symbol), date);
      if (q.currency !== currency) throw new Error("Currency mismatch");
      price = q.price;
    }
    return { r, price, fx: await deps.fxOn(currency, date) };
  });
  const pending: string[] = [];
  let created = 0;
  tx(db, () => {
    results.forEach((res, i) => {
      const r = due[i]!;
      if (res.status === "rejected") {
        pending.push(`${r.symbol} ${r.vest_date}`);
        deps.warn?.("RSU vest pricing failed", { symbol: r.symbol, date: r.vest_date, message: (res.reason as Error).message });
        return;
      }
      const { price, fx } = res.value;
      // OR IGNORE: a concurrent run may already have added it.
      const out = run(
        db,
        `INSERT OR IGNORE INTO transactions (instrument_id, date, side, qty, price, charges, source, external_id, fx)
         VALUES (?, ?, 'BUY', ?, ?, 0, 'rsu', ?, ?)`,
        Number(r.instrument_id), String(r.vest_date), Number(r.units) - Number(r.withheld), price * fx, rsuExternalId(Number(r.id)), fx,
      );
      if (out.changes > 0) created++;
    });
  });
  return { created, pending };
}

/** Removes the Holdings entry made from a vest, so it can be recreated after the vest is edited or deleted. */
export function unmaterialiseVest(db: Database, vestId: number): void {
  run(db, "DELETE FROM transactions WHERE external_id = ?", rsuExternalId(vestId));
}

/** RSU schedule: vested versus still to come. Vested shares also appear in Holdings once priced. */
export function buildRsu(db: Database, rates: Record<string, LatestRate>, asOf = todayIso()): RsuSummary {
  const rows = all(
    db,
    `SELECT v.id, v.instrument_id, v.grant_label, v.vest_date, v.units, v.withheld, v.fmv,
            i.symbol, i.name, i.currency, p.price, p.date AS price_date,
            t.price AS txn_price, t.fx AS txn_fx
     FROM rsu_vests v
     JOIN instruments i ON i.id = v.instrument_id
     LEFT JOIN prices p ON p.instrument_id = i.id
     LEFT JOIN transactions t ON t.external_id = 'rsu:' || v.id
     ORDER BY i.symbol, v.grant_label, v.vest_date, v.id`,
  );
  const byInst = new Map<number, RsuPosition>();
  for (const r of rows) {
    const id = Number(r.instrument_id);
    let pos = byInst.get(id);
    if (!pos) {
      const currency = String(r.currency);
      pos = {
        instrumentId: id, symbol: String(r.symbol), name: r.name == null ? null : String(r.name), currency,
        price: r.price == null ? null : Number(r.price), priceDate: r.price_date == null ? null : String(r.price_date),
        fx: currency === "INR" ? 1 : rates[currency]?.rate ?? null,
        total: 0, vested: 0, remaining: 0, inHoldings: 0, nextVest: null, grants: [],
      };
      byInst.set(id, pos);
    }
    const label = String(r.grant_label);
    let g = pos.grants.find((x) => x.label === label);
    if (!g) pos.grants.push((g = { label, total: 0, vested: 0, remaining: 0, vests: [] }));
    const units = Number(r.units);
    const withheld = Number(r.withheld);
    const date = String(r.vest_date);
    const vested = date <= asOf;
    const inHoldings = r.txn_price != null;
    const fx = r.txn_fx == null ? null : Number(r.txn_fx);
    g.vests.push({
      id: Number(r.id), date, units, withheld, fmv: r.fmv == null ? null : Number(r.fmv),
      costPrice: inHoldings && fx ? Number(r.txn_price) / fx : null, vested, inHoldings,
    });
    g.total += units;
    pos.total += units;
    if (vested) { g.vested += units; pos.vested += units; }
    else {
      g.remaining += units; pos.remaining += units;
      if (!pos.nextVest || date < pos.nextVest.date) pos.nextVest = { date, units };
      else if (date === pos.nextVest.date) pos.nextVest.units += units;
    }
    if (inHoldings) pos.inHoldings += units - withheld;
  }
  return { asOf, positions: [...byInst.values()] };
}
