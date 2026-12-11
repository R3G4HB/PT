import type { Database } from "./db.js";
import { all } from "./db.js";
import { runFifo } from "./domain/fifo.js";
import { todayIso } from "./domain/fy.js";
import { summarizeByFy, type FySummary } from "./domain/tax.js";
import type { AssetClass, CorporateAction, RealizedRow, Txn } from "./domain/types.js";
import { xirr, type Flow } from "./domain/xirr.js";
import type { LatestRate } from "./ingest/fx.js";

export interface HoldingView {
  instrumentId: number;
  symbol: string;
  name: string | null;
  assetClass: AssetClass;
  /** Currency the instrument's price is quoted and entered in. */
  currency: string;
  qty: number;
  /** INR figures. For foreign holdings, price and value use the latest exchange rate. */
  avgCost: number;
  invested: number;
  price: number | null;
  /** Price in the instrument's own currency (what you enter manually). */
  nativePrice: number | null;
  priceDate: string | null;
  value: number | null;
  unrealized: number | null;
  unrealizedPct: number | null;
  /** USD figures for foreign holdings only; null for rupee holdings or when no rate is available. */
  usd: UsdFigures | null;
  xirr: number | null;
  /** Hand-entered foreign shares: "MANUAL" (ESPP and similar) or "RSU". Null for everything else. */
  pool: "MANUAL" | "RSU" | null;
  /** XIRR of this holding and its sibling pools of the same ticker together (ESPP + RSU). Null when it has none. */
  groupXirr: number | null;
  /** "ledger" = from imported transactions, "broker" = Kite holdings only. */
  basis: "ledger" | "broker";
  warnings: string[];
}

export interface UsdFigures {
  avgCost: number;
  invested: number;
  price: number | null;
  value: number | null;
  unrealized: number | null;
  unrealizedPct: number | null;
}

export interface Portfolio {
  asOf: string;
  holdings: HoldingView[];
  realized: (RealizedRow & { symbol: string; name: string | null })[];
  taxByFy: FySummary[];
  totals: {
    invested: number;
    value: number;
    unrealized: number;
    dividends: number;
    xirr: number | null;
  };
  /** INR per 1 USD (latest), or null when it could not be fetched. */
  usdInr: LatestRate | null;
  allocation: { assetClass: AssetClass; value: number; pct: number }[];
}

interface InstrumentRow {
  id: number;
  symbol: string;
  name: string | null;
  asset_class: AssetClass;
  currency: string;
  key: string;
}

/** Holdings younger than this are left out of XIRR: annualising a few days of movement is noise. */
const MIN_XIRR_DAYS = 30;
const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

const rowToTxn = (r: Record<string, unknown>): Txn => ({
  id: Number(r.id),
  instrumentId: Number(r.instrument_id),
  date: String(r.date),
  side: r.side as Txn["side"],
  qty: Number(r.qty),
  price: Number(r.price),
  charges: Number(r.charges),
  fx: r.fx == null ? null : Number(r.fx),
});

/** Currencies (other than INR) that need a live rate: every foreign instrument, plus USD for the USD view. */
export function currenciesNeeded(db: Database): string[] {
  const set = new Set(["USD"]);
  for (const r of all(db, "SELECT DISTINCT currency FROM instruments")) set.add(String(r.currency));
  set.delete("INR");
  return [...set];
}

export function buildPortfolio(db: Database, rates: Record<string, LatestRate> = {}): Portfolio {
  const asOf = todayIso();
  const usdInr = rates.USD ?? null;
  const instruments = all(db, "SELECT id, symbol, name, asset_class, currency, key FROM instruments") as unknown as InstrumentRow[];
  const txnsBy = new Map<number, Txn[]>();
  for (const r of all(db, "SELECT * FROM transactions ORDER BY date, id")) {
    const t = rowToTxn(r);
    (txnsBy.get(t.instrumentId) ?? txnsBy.set(t.instrumentId, []).get(t.instrumentId)!).push(t);
  }
  const actionsBy = new Map<number, CorporateAction[]>();
  for (const r of all(db, "SELECT instrument_id, date, factor FROM corporate_actions")) {
    const a: CorporateAction = { instrumentId: Number(r.instrument_id), date: String(r.date), factor: Number(r.factor) };
    (actionsBy.get(a.instrumentId) ?? actionsBy.set(a.instrumentId, []).get(a.instrumentId)!).push(a);
  }
  const prices = new Map<number, { price: number; date: string }>();
  for (const r of all(db, "SELECT instrument_id, price, date FROM prices")) {
    prices.set(Number(r.instrument_id), { price: Number(r.price), date: String(r.date) });
  }
  const broker = new Map<number, { qty: number; avg: number }>();
  for (const r of all(db, "SELECT instrument_id, qty, avg_price FROM broker_holdings")) {
    broker.set(Number(r.instrument_id), { qty: Number(r.qty), avg: Number(r.avg_price) });
  }

  const classOf = new Map(instruments.map((i) => [i.id, i.asset_class]));
  const holdings: HoldingView[] = [];
  const realized: Portfolio["realized"] = [];
  const allFlows: Flow[] = [];
  const poolFlows = new Map<string, Flow[]>(); // ticker -> flows of ESPP and RSU shares together
  let dividends = 0;

  for (const inst of instruments) {
    const txns = txnsBy.get(inst.id) ?? [];
    const px = prices.get(inst.id) ?? null;
    const warnings: string[] = [];
    const flows: Flow[] = [];
    let basis: HoldingView["basis"] = "ledger";
    let qty = 0;
    let invested = 0;

    if (txns.length > 0) {
      const res = runFifo(txns, actionsBy.get(inst.id) ?? [], inst.asset_class);
      warnings.push(...res.errors);
      for (const r of res.realized) realized.push({ ...r, symbol: inst.symbol, name: inst.name });
      for (const l of res.lots) {
        qty += l.qty;
        invested += l.qty * l.costPerUnit;
      }
      for (const t of txns) {
        if (t.side === "BUY") flows.push({ date: t.date, amount: -(t.qty * t.price + t.charges) });
        else if (t.side === "SELL") flows.push({ date: t.date, amount: t.qty * t.price - t.charges });
        else {
          flows.push({ date: t.date, amount: t.qty * t.price });
          dividends += t.qty * t.price;
        }
      }
      const b = broker.get(inst.id);
      if (b && Math.abs(b.qty - qty) > 1e-6) {
        warnings.push(`Ledger shows ${qty} units but Zerodha shows ${b.qty}. Import missing trades or add a corporate action.`);
      }
    } else {
      const b = broker.get(inst.id);
      if (!b) continue;
      basis = "broker";
      qty = b.qty;
      invested = b.qty * b.avg;
    }

    if (qty <= 1e-9 && flows.length === 0) continue;

    // Exchange rate: live if available, otherwise the rate of the latest trade.
    let fxNow = 1;
    if (inst.currency !== "INR") {
      const live = rates[inst.currency]?.rate;
      const lastTradeFx = [...txns].reverse().find((t) => t.fx != null)?.fx ?? null;
      const rate = live ?? lastTradeFx;
      if (rate == null) {
        warnings.push(`No ${inst.currency} exchange rate available, so INR values are missing.`);
        fxNow = NaN;
      } else {
        fxNow = rate;
        if (live == null) warnings.push(`Live ${inst.currency} rate unavailable; INR values use the rate from your last trade.`);
      }
    }
    const priceInr = px && Number.isFinite(fxNow) ? px.price * fxNow : null;
    const value = qty <= 0 ? 0 : priceInr == null ? null : qty * priceInr;
    if (qty > 1e-9 && !px) warnings.push("No price available. Sync prices or enter one manually.");
    if (basis === "ledger" && value !== null && value > 0) flows.push({ date: asOf, amount: value });
    const sorted = flows.sort((a, b) => a.date.localeCompare(b.date));
    // A gain over a few days annualises to a meaningless figure, so very new holdings sit out of XIRR.
    const tooNew = sorted.length > 0 && daysBetween(sorted[0]!.date, asOf) < MIN_XIRR_DAYS;
    const useXirr = basis === "ledger" && !tooNew;
    if (useXirr) allFlows.push(...sorted);
    const pool = inst.key.startsWith("MANUAL:") ? "MANUAL" : inst.key.startsWith("RSU:") ? "RSU" : null;
    if (pool && basis === "ledger") {
      const k = `${inst.currency}:${inst.symbol}`;
      (poolFlows.get(k) ?? poolFlows.set(k, []).get(k)!).push(...sorted);
    }

    const unrealized = value === null ? null : value - invested;
    const unrealizedPct = value === null || invested <= 0 ? null : (value - invested) / invested;

    // USD view. USD instruments use true USD cost (INR cost divided by each lot's own
    // trade-date rate); everything else is converted at today's USD rate.
    let usd: UsdFigures | null = null;
    if (inst.currency === "USD" && txns.length > 0 && txns.every((t) => t.fx != null && t.fx > 0)) {
      const nativeRes = runFifo(
        txns.map((t) => ({ ...t, price: t.price / t.fx!, charges: t.charges / t.fx! })),
        actionsBy.get(inst.id) ?? [],
        inst.asset_class,
      );
      const nInvested = nativeRes.lots.reduce((s, l) => s + l.qty * l.costPerUnit, 0);
      const nValue = px && qty > 0 ? qty * px.price : qty > 0 ? null : 0;
      usd = {
        avgCost: qty > 0 ? nInvested / qty : 0,
        invested: nInvested,
        price: px?.price ?? null,
        value: nValue,
        unrealized: nValue === null ? null : nValue - nInvested,
        unrealizedPct: nValue === null || nInvested <= 0 ? null : (nValue - nInvested) / nInvested,
      };
    } else if (usdInr && inst.currency !== "INR") {
      const c = (n: number | null) => (n == null || !Number.isFinite(n) ? null : n / usdInr.rate);
      usd = {
        avgCost: c(qty > 0 ? invested / qty : 0) ?? 0,
        invested: c(invested) ?? 0,
        price: c(priceInr),
        value: c(value),
        unrealized: c(unrealized),
        unrealizedPct,
      };
      if (inst.currency === "USD") {
        warnings.push("Exact USD cost needs the exchange rate of each trade. Re-upload your IBKR file to add it.");
      }
    }

    holdings.push({
      instrumentId: inst.id,
      symbol: inst.symbol,
      name: inst.name,
      assetClass: inst.asset_class,
      currency: inst.currency,
      qty,
      avgCost: qty > 0 ? invested / qty : 0,
      invested,
      price: priceInr,
      nativePrice: px?.price ?? null,
      priceDate: px?.date ?? null,
      value,
      unrealized,
      unrealizedPct,
      usd,
      xirr: useXirr ? xirr(sorted) : null,
      pool,
      groupXirr: null,
      basis,
      warnings,
    });
  }

  for (const h of holdings) {
    if (!h.pool) continue;
    const f = (poolFlows.get(`${h.currency}:${h.symbol}`) ?? []).sort((a, b) => a.date.localeCompare(b.date));
    const tooNewAll = f.length === 0 || daysBetween(f[0]!.date, asOf) < MIN_XIRR_DAYS;
    h.groupXirr = tooNewAll ? null : xirr(f);
  }

  const open = holdings.filter((h) => h.qty > 1e-9);
  const invested = open.reduce((s, h) => s + h.invested, 0);
  const value = open.reduce((s, h) => s + (h.value ?? h.invested), 0);
  const ledgerFlows = allFlows.sort((a, b) => a.date.localeCompare(b.date));

  const byClass = new Map<AssetClass, number>();
  for (const h of open) byClass.set(h.assetClass, (byClass.get(h.assetClass) ?? 0) + (h.value ?? h.invested));

  return {
    asOf,
    holdings: holdings.sort((a, b) => (b.value ?? 0) - (a.value ?? 0)),
    realized: realized.sort((a, b) => b.sellDate.localeCompare(a.sellDate)),
    taxByFy: summarizeByFy(realized, (id) => classOf.get(id) ?? "OTHER"),
    totals: {
      invested,
      value,
      unrealized: value - invested,
      dividends,
      xirr: xirr(ledgerFlows),
    },
    usdInr,
    allocation: [...byClass]
      .map(([assetClass, v]) => ({ assetClass, value: v, pct: value > 0 ? v / value : 0 }))
      .sort((a, b) => b.value - a.value),
  };
}
