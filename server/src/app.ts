import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import { createClient } from "@supabase/supabase-js";
import { randomBytes } from "node:crypto";
import type { Database } from "./db.js";
import { z } from "zod";
import { all, one, run, tx } from "./db.js";
import { todayIso } from "./domain/fy.js";
import { ASSET_CLASSES, type AssetClass } from "./domain/types.js";
import { fetchNavAll } from "./ingest/amfi.js";
import { parseTradeCsv } from "./ingest/consoleCsv.js";
import { currencyRanges, parseIbkrTrades, toInr } from "./ingest/ibkr.js";
import { latestRates, loadRates, rateOn, type LatestRates, type RateTable } from "./ingest/fx.js";
import { yahooCloseOn, yahooQuote, type CloseFetcher, type QuoteFetcher } from "./ingest/quotes.js";
import type { AmfiNav } from "./ingest/amfi.js";
import { setPrice } from "./prices.js";
import { buildRsu, materialiseVests, unmaterialiseVest, type RsuDeps } from "./rsu.js";
import { createSyncService, syncForeignPrices, type SyncDeps } from "./sync.js";
import {
  clearKiteSession, exchangeRequestToken, fetchKiteHoldings, kiteConfigured,
  kiteConnected, kiteLoginUrl, safeEqual,
} from "./ingest/kite.js";
import { buildPortfolio, currenciesNeeded } from "./portfolio.js";

const assetClassSchema = z.enum(ASSET_CLASSES);
const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

interface InstrumentInput {
  symbol: string;
  isin: string | null;
  name: string | null;
  assetClass: AssetClass;
  /** Currency prices are quoted in. Defaults to INR. */
  currency?: string;
  /** Namespaces ISIN-less symbols (e.g. "IBKR") so a US "INFY" never merges with NSE "INFY". */
  scope?: string;
}

/** Finds or creates an instrument. ISIN is the preferred identity; symbol is the fallback. */
export function upsertInstrument(db: Database, i: InstrumentInput): number {
  const symbol = i.symbol.toUpperCase();
  const symbolKey = i.scope ? `${i.scope}:${symbol}` : symbol;
  let row = i.isin ? one(db, "SELECT id FROM instruments WHERE key = ?", i.isin) : undefined;
  if (!row) row = one(db, "SELECT id FROM instruments WHERE key = ?", symbolKey);
  if (!row && i.isin) row = one(db, "SELECT id FROM instruments WHERE isin = ?", i.isin);
  if (row) {
    const id = Number(row.id);
    if (i.isin) run(db, "UPDATE instruments SET key = ?, isin = ? WHERE id = ? AND (isin IS NULL OR isin = ?)", i.isin, i.isin, id, i.isin);
    if (i.name) run(db, "UPDATE instruments SET name = ? WHERE id = ? AND name IS NULL", i.name, id);
    if (i.currency && i.currency !== "INR") run(db, "UPDATE instruments SET currency = ? WHERE id = ? AND currency = 'INR'", i.currency, id);
    return id;
  }
  const res = run(
    db,
    "INSERT INTO instruments (key, symbol, isin, name, asset_class, currency) VALUES (?, ?, ?, ?, ?, ?)",
    i.isin ?? symbolKey, symbol, i.isin, i.name, i.assetClass, i.currency ?? "INR",
  );
  return Number(res.lastInsertRowid);
}

export function buildApp(
  db: Database,
  opts: {
    port: number;
    staticDir?: string;
    rates?: LatestRates;
    quote?: QuoteFetcher;
    /** Closing price on a past date, for pricing RSU vests. */
    closeOn?: CloseFetcher;
    /** INR per 1 unit of a currency on a past date. */
    fxOn?: RsuDeps["fxOn"];
    /** Exchange rates for a date range in one request (used for several purchases at once). */
    fxRange?: (currency: string, min: string, max: string) => Promise<RateTable>;
    navs?: () => Promise<AmfiNav[]>;
    /** Minutes between automatic price refreshes. 0 (default) disables the scheduler. */
    autoRefreshMinutes?: number;
  },
): FastifyInstance {
  const getRates = opts.rates ?? latestRates;
  const getQuote = opts.quote ?? yahooQuote;
  const fxRange = opts.fxRange ?? ((currency: string, min: string, max: string) => loadRates(new Map([[currency, { min, max }]])));
  const fxOn: RsuDeps["fxOn"] = opts.fxOn ?? (async (currency, date) => rateOn(await fxRange(currency, date, date), currency, date));
  const app = Fastify({
    bodyLimit: 10 * 1024 * 1024,
    logger: process.env.VITEST ? false : { level: "info", redact: ["req.headers.authorization", "req.headers.cookie"] },
  });

  const syncDeps: SyncDeps = {
    quote: getQuote,
    fetchNavs: opts.navs ?? fetchNavAll,
    closeOn: opts.closeOn ?? yahooCloseOn,
    fxOn,
    warn: (m, c) => app.log.warn(c ?? {}, m),
  };

  const webOrigin = process.env.WEB_ORIGIN ?? "http://localhost:5173";
  const primaryWebOrigin = webOrigin.split(",")[0]!.trim();
  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;
  const allowedUserId = process.env.SUPABASE_ALLOWED_USER_ID;
  if ((!supabaseUrl || !supabaseAnonKey || !allowedUserId) && !process.env.VITEST) throw new Error("Supabase authentication configuration is missing");
  const authClient = supabaseUrl && supabaseAnonKey ? createClient(supabaseUrl, supabaseAnonKey, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
  app.register(cors, { origin: webOrigin.split(",").map((x) => x.trim()), methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"], allowedHeaders: ["content-type", "authorization"] });
  app.addHook("onRequest", async (req, reply) => {
    if (process.env.VITEST || req.url === "/api/health" || req.url.startsWith("/api/kite/callback") || req.method === "OPTIONS") return;
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token) return reply.code(401).send({ error: "Authentication required" });
    if (!authClient) return reply.code(503).send({ error: "Authentication is not configured" });
    const { data, error } = await authClient.auth.getUser(token);
    if (error || !data.user || data.user.id !== allowedUserId) return reply.code(401).send({ error: "Invalid or unauthorized session" });
  });

  app.addHook("onSend", async (_req, reply) => {
    reply.header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'");
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Referrer-Policy", "no-referrer");
  });

  app.setErrorHandler((err: Error, req, reply) => {
    if (err instanceof z.ZodError) return reply.code(400).send({ error: "Invalid request" });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) return reply.code(status).send({ error: "Invalid request" });
    req.log.error({ err: { message: err.message } }, "request failed");
    return reply.code(500).send({ error: "Something went wrong" });
  });

  app.get("/api/health", async () => ({ ok: true }));
  app.get("/api/portfolio", async () => buildPortfolio(db, await getRates(currenciesNeeded(db))));

  // ---- Transactions ----
  app.get("/api/transactions", async () =>
    all(
      db,
      `SELECT t.id, t.date, t.side, t.qty, t.price, t.charges, t.source, i.symbol, i.asset_class AS assetClass
       FROM transactions t JOIN instruments i ON i.id = t.instrument_id
       ORDER BY t.date DESC, t.id DESC LIMIT 5000`,
    ),
  );

  const txnBody = z.object({
    symbol: z.string().trim().min(1).max(100),
    name: z.string().trim().max(200).optional(),
    assetClass: assetClassSchema,
    date: dateSchema,
    side: z.enum(["BUY", "SELL", "DIVIDEND"]),
    qty: z.number().positive().finite(),
    price: z.number().min(0).finite(),
    charges: z.number().min(0).finite().default(0),
    /** Price and charges are in this currency. Non-INR is only allowed for foreign stocks. */
    currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default("INR"),
    /** INR per 1 unit of `currency` actually paid. Omit to use the ECB rate on the trade date. */
    fx: z.number().positive().finite().optional(),
    /** Foreign stocks only: "RSU" books the trade against your RSU shares, so you can sell them. */
    pool: z.enum(["MANUAL", "RSU"]).default("MANUAL"),
  });

  app.post("/api/transactions", async (req, reply) => {
    const b = txnBody.parse(req.body);
    const foreign = b.currency !== "INR";
    if (foreign && b.assetClass !== "FOREIGN_EQUITY") return reply.code(400).send({ error: "Invalid request" });
    // Network work happens before any write, as in the IBKR import.
    let fx = 1;
    if (foreign) {
      try {
        fx = b.fx ?? rateOn(await loadRates(new Map([[b.currency, { min: b.date, max: b.date }]])), b.currency, b.date);
      } catch (e) {
        req.log.error({ err: { message: (e as Error).message } }, "manual FX lookup failed");
        return reply.code(502).send({ error: "Could not get the exchange rate. Enter it by hand." });
      }
    }
    const out = tx(db, () => {
      const instId = upsertInstrument(db, {
        symbol: b.symbol, isin: null, name: b.name ?? null, assetClass: b.assetClass,
        currency: b.currency, scope: foreign ? b.pool : undefined,
      });
      const cur = String(one(db, "SELECT currency FROM instruments WHERE id = ?", instId)?.currency);
      if (cur !== b.currency) return null; // one instrument, one currency
      return Number(
        run(
          db,
          "INSERT INTO transactions (instrument_id, date, side, qty, price, charges, source, fx) VALUES (?, ?, ?, ?, ?, ?, 'manual', ?)",
          instId, b.date, b.side, b.qty, b.price * fx, b.charges * fx, foreign ? fx : null,
        ).lastInsertRowid,
      );
    });
    if (out === null) return reply.code(409).send({ error: "That holding already exists in another currency" });
    return reply.code(201).send({ id: out });
  });

  app.delete("/api/transactions/:id", async (req, reply) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
    run(db, "DELETE FROM transactions WHERE id = ?", id);
    return reply.code(204).send();
  });

  // ---- Several purchases at once (e.g. monthly ESPP) ----
  app.post("/api/transactions/bulk", async (req, reply) => {
    const b = z
      .object({
        symbol: z.string().trim().min(1).max(100),
        name: z.string().trim().max(200).optional(),
        currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).refine((c) => c !== "INR"),
        pool: z.enum(["MANUAL", "RSU"]).default("MANUAL"),
        side: z.enum(["BUY", "SELL"]).default("BUY"),
        entries: z
          .array(z.object({ date: dateSchema, qty: z.number().positive().finite(), price: z.number().min(0).finite(), fx: z.number().positive().finite().optional() }))
          .min(1)
          .max(500),
      })
      .parse(req.body);
    // One rate lookup for the whole date range, before any write.
    let rates;
    try {
      const dates = b.entries.map((e) => e.date).sort();
      rates = b.entries.every((e) => e.fx !== undefined)
        ? null
        : await fxRange(b.currency, dates[0]!, dates.at(-1)!);
    } catch (e) {
      req.log.error({ err: { message: (e as Error).message } }, "bulk FX lookup failed");
      return reply.code(502).send({ error: "Could not get exchange rates. Nothing was added." });
    }
    let fxs: number[];
    try {
      fxs = b.entries.map((e) => e.fx ?? rateOn(rates!, b.currency, e.date));
    } catch {
      return reply.code(502).send({ error: "Could not get exchange rates. Nothing was added." });
    }
    const out = tx(db, () => {
      const instId = upsertInstrument(db, {
        symbol: b.symbol, isin: null, name: b.name ?? null, assetClass: "FOREIGN_EQUITY", currency: b.currency, scope: b.pool,
      });
      const cur = String(one(db, "SELECT currency FROM instruments WHERE id = ?", instId)?.currency);
      if (cur !== b.currency) return null;
      let added = 0;
      let duplicates = 0;
      b.entries.forEach((e, i) => {
        // Pasting the same month twice must not double it.
        const dup = one(db, "SELECT id FROM transactions WHERE instrument_id = ? AND date = ? AND side = ? AND qty = ? AND source = 'manual'", instId, e.date, b.side, e.qty);
        if (dup) { duplicates++; return; }
        run(
          db,
          "INSERT INTO transactions (instrument_id, date, side, qty, price, charges, source, fx) VALUES (?, ?, ?, ?, ?, 0, 'manual', ?)",
          instId, e.date, b.side, e.qty, e.price * fxs[i]!, fxs[i]!,
        );
        added++;
      });
      return { added, duplicates };
    });
    if (out === null) return reply.code(409).send({ error: "That holding already exists in another currency" });
    return reply.code(201).send(out);
  });

  // ---- Editing hand-entered transactions ----
  const idParam = z.object({ id: z.coerce.number().int().positive() });

  /** Transactions of one holding with prices in the holding's own currency. */
  app.get("/api/instruments/:id/transactions", async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const inst = one(db, "SELECT id, symbol, currency FROM instruments WHERE id = ?", id);
    if (!inst) return reply.code(404).send({ error: "Not found" });
    const rows = all(
      db,
      "SELECT id, date, side, qty, price, charges, fx, source FROM transactions WHERE instrument_id = ? ORDER BY date DESC, id DESC",
      id,
    ).map((r) => {
      const fx = r.fx == null ? null : Number(r.fx);
      const div = fx && fx > 0 ? fx : 1; // stored in INR; convert back to the holding's currency
      return {
        id: Number(r.id), date: String(r.date), side: String(r.side), qty: Number(r.qty),
        price: Number(r.price) / div, charges: Number(r.charges) / div, fx, source: String(r.source),
        editable: r.source === "manual",
      };
    });
    return { symbol: String(inst.symbol), currency: String(inst.currency), rows };
  });

  /** Only hand-entered rows can be edited. Imports are corrected by re-importing; RSU rows by editing the vest. */
  app.put("/api/transactions/:id", async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const b = z
      .object({
        date: dateSchema.optional(),
        qty: z.number().positive().finite().optional(),
        /** In the holding's own currency. */
        price: z.number().min(0).finite().optional(),
        charges: z.number().min(0).finite().optional(),
        /** INR per 1 unit of the holding's currency. */
        fx: z.number().positive().finite().optional(),
      })
      .refine((x) => Object.values(x).some((v) => v !== undefined))
      .parse(req.body);
    const t = one(
      db,
      "SELECT t.id, t.date, t.price, t.charges, t.fx, t.source, i.currency FROM transactions t JOIN instruments i ON i.id = t.instrument_id WHERE t.id = ?",
      id,
    );
    if (!t) return reply.code(404).send({ error: "Not found" });
    if (t.source !== "manual") return reply.code(409).send({ error: "Only hand-entered transactions can be edited" });

    const foreign = String(t.currency) !== "INR";
    const oldFx = t.fx == null ? null : Number(t.fx);
    let fx = 1;
    if (foreign) {
      const dateChanged = b.date !== undefined && b.date !== String(t.date);
      try {
        // A new date with no rate given gets the market rate for that day; otherwise the stored rate stays.
        fx = b.fx ?? (dateChanged || !oldFx ? await fxOn(String(t.currency), b.date ?? String(t.date)) : oldFx);
      } catch (e) {
        req.log.error({ err: { message: (e as Error).message } }, "manual FX lookup failed");
        return reply.code(502).send({ error: "Could not get the exchange rate. Enter it by hand." });
      }
    }
    const oldDiv = foreign && oldFx ? oldFx : 1;
    const nativePrice = b.price ?? Number(t.price) / oldDiv;
    const nativeCharges = b.charges ?? Number(t.charges) / oldDiv;
    run(
      db,
      "UPDATE transactions SET date = COALESCE(?, date), qty = COALESCE(?, qty), price = ?, charges = ?, fx = ? WHERE id = ?",
      b.date ?? null, b.qty ?? null, nativePrice * fx, nativeCharges * fx, foreign ? fx : null, id,
    );
    return reply.code(204).send();
  });

  // ---- RSUs (tracked apart from holdings) ----
  const rsuCurrency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).refine((c) => c !== "INR");
  const rsuBody = z.object({
    symbol: z.string().trim().min(1).max(30),
    name: z.string().trim().max(200).optional(),
    currency: rsuCurrency.default("USD"),
    grant: z.string().trim().min(1).max(60).default("Grant"),
    vests: z
      .array(z.object({
        date: dateSchema,
        units: z.number().positive().finite(),
        /** Units withheld for tax on vest day. Only units minus this are added to Holdings. */
        withheld: z.number().min(0).finite().default(0),
        /** Price per share on vest day, if you know it. Otherwise the market close is used. */
        fmv: z.number().positive().finite().optional(),
      }).refine((v) => v.withheld < v.units))
      .min(1).max(200),
  });
  app.get("/api/rsu", async () => buildRsu(db, await getRates(currenciesNeeded(db))));
  app.post("/api/rsu", async (req, reply) => {
    const b = rsuBody.parse(req.body);
    const added = tx(db, () => {
      const instId = upsertInstrument(db, {
        // Own instrument (scope RSU), so RSU shares keep a separate cost basis and XIRR from, say, ESPP shares of the same ticker.
        symbol: b.symbol, isin: null, name: b.name ?? `${b.symbol.toUpperCase()} RSU`, assetClass: "FOREIGN_EQUITY", currency: b.currency, scope: "RSU",
      });
      const cur = String(one(db, "SELECT currency FROM instruments WHERE id = ?", instId)?.currency);
      if (cur !== b.currency) return null; // one instrument, one currency
      for (const v of b.vests) {
        run(
          db,
          "INSERT INTO rsu_vests (instrument_id, grant_label, vest_date, units, withheld, fmv) VALUES (?, ?, ?, ?, ?, ?)",
          instId, b.grant, v.date, v.units, v.withheld, v.fmv ?? null,
        );
      }
      return b.vests.length;
    });
    if (added === null) return reply.code(409).send({ error: "That stock already exists in another currency" });
    // Vests already in the past go straight into Holdings. Lookup failures stay pending and are retried.
    const m = await materialiseVests(db, syncDeps);
    return reply.code(201).send({ added, inHoldings: m.created, pending: m.pending });
  });
  app.put("/api/rsu/:id", async (req, reply) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
    const b = z
      .object({
        date: dateSchema.optional(),
        units: z.number().positive().finite().optional(),
        grant: z.string().trim().min(1).max(60).optional(),
        withheld: z.number().min(0).finite().optional(),
        /** null clears a price you entered, so the market close is used again. */
        fmv: z.number().positive().finite().nullable().optional(),
      })
      .refine((x) => Object.values(x).some((v) => v !== undefined))
      .parse(req.body);
    const res = tx(db, () => {
      const r = run(
        db,
        `UPDATE rsu_vests SET vest_date = COALESCE(?, vest_date), units = COALESCE(?, units), grant_label = COALESCE(?, grant_label),
           withheld = COALESCE(?, withheld), fmv = CASE WHEN ? THEN ? ELSE fmv END WHERE id = ?`,
        b.date ?? null, b.units ?? null, b.grant ?? null, b.withheld ?? null, b.fmv === undefined ? 0 : 1, b.fmv ?? null, id,
      );
      const v = one(db, "SELECT units, withheld FROM rsu_vests WHERE id = ?", id);
      if (v && Number(v.withheld) >= Number(v.units)) throw new z.ZodError([]); // withheld can't swallow the whole vest
      // The Holdings entry was built from the old values. Drop it; it is rebuilt just below.
      if (r.changes > 0) unmaterialiseVest(db, id);
      return r;
    });
    if (res.changes === 0) return reply.code(404).send({ error: "Not found" });
    await materialiseVests(db, syncDeps);
    return reply.code(204).send();
  });
  app.delete("/api/rsu/:id", async (req, reply) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
    tx(db, () => {
      unmaterialiseVest(db, id);
      run(db, "DELETE FROM rsu_vests WHERE id = ?", id);
    });
    return reply.code(204).send();
  });

  // ---- CSV import ----
  const csvBody = z.object({ content: z.string().min(1).max(10 * 1024 * 1024) });
  app.post("/api/import/csv", async (req) => {
    const { content } = csvBody.parse(req.body);
    const parsed = parseTradeCsv(content);
    let added = 0;
    let duplicates = 0;
    tx(db, () => {
      for (const r of parsed.rows) {
        const instId = upsertInstrument(db, r);
        const res = run(
          db,
          "INSERT OR IGNORE INTO transactions (instrument_id, date, side, qty, price, charges, source, external_id) VALUES (?, ?, ?, ?, ?, ?, 'csv', ?)",
          instId, r.date, r.side, r.qty, r.price, r.charges, r.externalId,
        );
        if (Number(res.changes) > 0) added++; else duplicates++;
      }
    });
    return { added, duplicates, errors: parsed.errors.slice(0, 50), errorCount: parsed.errors.length };
  });

  // ---- IBKR (Flex Query trades CSV, converted to INR at the trade-date rate) ----
  app.post("/api/import/ibkr", async (req, reply) => {
    const { content } = csvBody.parse(req.body);
    const parsed = parseIbkrTrades(content);
    if (parsed.trades.length === 0) {
      return { added: 0, duplicates: 0, skipped: parsed.skipped, errors: parsed.errors.slice(0, 50), errorCount: parsed.errors.length };
    }
    // Everything that can fail (network, missing rates) happens before any write,
    // so a failed import never leaves a half-imported file.
    let converted;
    try {
      const rates = await loadRates(currencyRanges(parsed.trades));
      converted = parsed.trades.map((t) => ({ t, inr: toInr(t, rates) }));
    } catch (e) {
      req.log.error({ err: { message: (e as Error).message } }, "IBKR FX conversion failed");
      return reply.code(502).send({ error: "Could not get exchange rates. Nothing was imported." });
    }
    let added = 0;
    let duplicates = 0;
    const errors = [...parsed.errors];
    tx(db, () => {
      for (const { t, inr } of converted) {
        const instId = upsertInstrument(db, {
          symbol: t.symbol, isin: t.isin, name: t.name, assetClass: "FOREIGN_EQUITY", scope: "IBKR", currency: t.currency,
        });
        // One instrument, one currency: mixing would make stored rates meaningless.
        const cur = String(one(db, "SELECT currency FROM instruments WHERE id = ?", instId)?.currency);
        if (cur !== t.currency) {
          errors.push(`${t.symbol} on ${t.date}: currency ${t.currency} differs from existing ${cur} position, not imported`);
          continue;
        }
        const existing = one(db, "SELECT id FROM transactions WHERE external_id = ?", t.externalId);
        if (existing) {
          // Re-uploads fill in the exchange rate on trades imported before it was stored.
          run(db, "UPDATE transactions SET fx = ? WHERE id = ? AND fx IS NULL", inr.fx, Number(existing.id));
          duplicates++;
          continue;
        }
        run(
          db,
          "INSERT INTO transactions (instrument_id, date, side, qty, price, charges, source, external_id, fx) VALUES (?, ?, ?, ?, ?, ?, 'ibkr', ?, ?)",
          instId, t.date, t.side, t.qty, inr.price, inr.charges, t.externalId, inr.fx,
        );
        added++;
      }
    });
    return { added, duplicates, skipped: parsed.skipped, errors: errors.slice(0, 50), errorCount: errors.length };
  });

  // ---- Manual price and corporate actions ----
  app.put("/api/prices/:instrumentId", async (req, reply) => {
    const { instrumentId } = z.object({ instrumentId: z.coerce.number().int().positive() }).parse(req.params);
    const { price } = z.object({ price: z.number().positive().finite() }).parse(req.body);
    if (!one(db, "SELECT id FROM instruments WHERE id = ?", instrumentId)) return reply.code(404).send({ error: "Not found" });
    setPrice(db, instrumentId, price, todayIso(), "manual");
    return reply.code(204).send();
  });

  app.get("/api/corporate-actions", async () =>
    all(
      db,
      `SELECT c.id, c.date, c.factor, c.note, i.symbol FROM corporate_actions c
       JOIN instruments i ON i.id = c.instrument_id ORDER BY c.date DESC`,
    ),
  );
  app.post("/api/corporate-actions", async (req, reply) => {
    const b = z
      .object({
        instrumentId: z.number().int().positive(),
        date: dateSchema,
        factor: z.number().positive().finite(),
        note: z.string().trim().max(200).optional(),
      })
      .parse(req.body);
    if (!one(db, "SELECT id FROM instruments WHERE id = ?", b.instrumentId)) return reply.code(404).send({ error: "Not found" });
    const res = run(db, "INSERT INTO corporate_actions (instrument_id, date, factor, note) VALUES (?, ?, ?, ?)", b.instrumentId, b.date, b.factor, b.note ?? null);
    return reply.code(201).send({ id: Number(res.lastInsertRowid) });
  });
  app.delete("/api/corporate-actions/:id", async (req, reply) => {
    const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
    run(db, "DELETE FROM corporate_actions WHERE id = ?", id);
    return reply.code(204).send();
  });

  // ---- Automatic and manual price refresh ----
  const sync = createSyncService(db, syncDeps, opts.autoRefreshMinutes ?? 0);
  app.addHook("onReady", async () => sync.start());
  app.addHook("onClose", async () => sync.stop());

  app.get("/api/sync/status", async () => sync.status());
  app.post("/api/sync/all", async () => {
    await sync.runAll(true);
    return sync.status();
  });

  app.post("/api/sync/foreign-prices", async () => {
    const r = await syncForeignPrices(db, syncDeps);
    return { updated: r.updated, failed: r.failed };
  });

  // ---- AMFI NAV ----
  app.post("/api/sync/amfi", async (req, reply) => {
    const mfs = all(db, "SELECT id, isin FROM instruments WHERE asset_class IN ('MF_EQUITY','MF_DEBT') AND isin IS NOT NULL");
    if (mfs.length === 0) return { updated: 0 };
    let navs;
    try {
      navs = await fetchNavAll();
    } catch (e) {
      req.log.error({ err: { message: (e as Error).message } }, "AMFI fetch failed");
      return reply.code(502).send({ error: "Could not fetch NAVs" });
    }
    const byIsin = new Map(navs.map((n) => [n.isin, n]));
    let updated = 0;
    tx(db, () => {
      for (const m of mfs) {
        const n = byIsin.get(String(m.isin));
        if (n) { setPrice(db, Number(m.id), n.nav, n.date, "amfi"); updated++; }
      }
    });
    return { updated };
  });

  // ---- Zerodha Kite ----
  let loginState: string | null = null;

  app.get("/api/kite/status", async () => ({ configured: kiteConfigured(), connected: kiteConnected() }));

  app.get("/api/kite/login", async (_req, reply) => {
    if (!kiteConfigured()) return reply.code(400).send({ error: "Kite is not configured" });
    loginState = randomBytes(24).toString("base64url");
    const redirectParams = encodeURIComponent(`state=${loginState}`);
    return { url: `${kiteLoginUrl()}&redirect_params=${redirectParams}` };
  });

  // Register the public backend URL + /api/kite/callback in the Kite developer console.
  app.get("/api/kite/callback", async (req, reply) => {
    const q = z
      .object({ request_token: z.string().min(1).max(200), state: z.string().min(1).max(200), status: z.string().optional() })
      .safeParse(req.query);
    if (!q.success || !loginState || !safeEqual(q.data.state, loginState) || q.data.status === "error") {
      return reply.code(400).type("text/plain").send("Login failed. Close this tab and try again.");
    }
    loginState = null;
    try {
      await exchangeRequestToken(q.data.request_token);
    } catch (e) {
      req.log.error({ err: { message: (e as Error).message } }, "Kite login failed");
      return reply.code(502).type("text/plain").send("Login failed. Close this tab and try again.");
    }
    return reply.redirect(primaryWebOrigin);
  });

  app.post("/api/kite/logout", async (_req, reply) => {
    clearKiteSession();
    return reply.code(204).send();
  });

  app.post("/api/kite/sync", async (req, reply) => {
    if (!kiteConnected()) return reply.code(401).send({ error: "Not connected to Zerodha" });
    let holdings;
    try {
      holdings = await fetchKiteHoldings();
    } catch (e) {
      req.log.error({ err: { message: (e as Error).message } }, "Kite sync failed");
      return reply.code(502).send({ error: "Could not sync from Zerodha" });
    }
    const today = todayIso();
    tx(db, () => {
      run(db, "DELETE FROM broker_holdings");
      for (const h of holdings) {
        const id = upsertInstrument(db, {
          symbol: h.symbol, isin: h.isin, name: h.name, assetClass: h.isMf ? "MF_EQUITY" : "EQUITY",
        });
        run(db, "INSERT INTO broker_holdings (instrument_id, qty, avg_price, updated_at) VALUES (?, ?, ?, ?)", id, h.qty, h.avgPrice, today);
        if (h.lastPrice > 0) setPrice(db, id, h.lastPrice, today, "kite");
      }
    });
    return { holdings: holdings.length };
  });

  // ---- Tax export (FY-wise realised gains) ----
  app.get("/api/export/realized.csv", async (req, reply) => {
    const { fy } = z.object({ fy: z.string().regex(/^\d{4}-\d{2}$/).optional() }).parse(req.query);
    const p = buildPortfolio(db);
    const esc = (v: string | number) => {
      let s = String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // neutralise spreadsheet formulas
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = "FY,Symbol,Buy date,Sell date,Qty,Cost,Proceeds,Gain,Term";
    const lines = p.realized
      .filter((r) => !fy || r.fy === fy)
      .map((r) => [r.fy, r.symbol, r.buyDate, r.sellDate, r.qty, r.cost.toFixed(2), r.proceeds.toFixed(2), r.gain.toFixed(2), r.term].map(esc).join(","));
    return reply.type("text/csv").header("Content-Disposition", 'attachment; filename="realized.csv"').send([header, ...lines].join("\n"));
  });

  app.get("/api/export/backup.json", async (_req, reply) => {
    const backup = {
      format: "portfolio-tracker-backup",
      version: 1,
      createdAt: new Date().toISOString(),
      tables: {
        instruments: all(db, "SELECT * FROM instruments ORDER BY id"),
        transactions: all(db, "SELECT * FROM transactions ORDER BY id"),
        corporate_actions: all(db, "SELECT * FROM corporate_actions ORDER BY id"),
        prices: all(db, "SELECT * FROM prices ORDER BY instrument_id"),
        rsu_vests: all(db, "SELECT * FROM rsu_vests ORDER BY id"),
        broker_holdings: all(db, "SELECT * FROM broker_holdings ORDER BY instrument_id"),
      },
    };
    return reply.type("application/json").header("Content-Disposition", 'attachment; filename="portfolio-backup.json"').send(JSON.stringify(backup));
  });

  return app;
}
