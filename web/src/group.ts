import type { Holding } from "./api.js";

/** One line in the Holdings table: a single holding, or a parent combining ESPP and RSU shares of one ticker. */
export interface Row {
  key: string;
  /** What the line shows. For a group this is the sum of its parts. */
  h: Holding;
  /** Present for a group: the separate ESPP / RSU holdings, in that order. */
  parts: Holding[] | null;
}

export const POOL_LABEL = { MANUAL: "ESPP", RSU: "RSU" } as const;

const sum = (parts: Holding[], f: (h: Holding) => number) => parts.reduce((s, p) => s + f(p), 0);
/** Sum, or null if any part is unknown, so a missing price never looks like zero. */
const sumOrNull = (parts: Holding[], f: (h: Holding) => number | null) =>
  parts.some((p) => f(p) == null) ? null : sum(parts, (p) => f(p)!);

export function combine(parts: Holding[]): Holding {
  const first = parts[0]!;
  const qty = sum(parts, (p) => p.qty);
  const invested = sum(parts, (p) => p.invested);
  const value = sumOrNull(parts, (p) => p.value);
  const unrealized = sumOrNull(parts, (p) => p.unrealized);
  const usd = parts.every((p) => p.usd)
    ? (() => {
        const inv = sum(parts, (p) => p.usd!.invested);
        const val = sumOrNull(parts, (p) => p.usd!.value);
        const unr = sumOrNull(parts, (p) => p.usd!.unrealized);
        return {
          avgCost: qty > 0 ? inv / qty : 0, invested: inv, price: first.usd!.price, value: val, unrealized: unr,
          unrealizedPct: unr == null || inv <= 0 ? null : unr / inv,
        };
      })()
    : null;
  const labels = parts.map((p) => POOL_LABEL[p.pool ?? "MANUAL"]);
  return {
    ...first,
    name: `${first.symbol} ${labels.join(" + ")}`,
    qty, invested, value, unrealized, usd,
    avgCost: qty > 0 ? invested / qty : 0,
    unrealizedPct: unrealized == null || invested <= 0 ? null : unrealized / invested,
    xirr: first.groupXirr,
    pool: null,
    warnings: parts.flatMap((p) => p.warnings),
  };
}

/** Folds ESPP and RSU holdings of the same ticker into one parent. Everything else is left alone. */
export function buildRows(holdings: Holding[]): Row[] {
  const groups = new Map<string, Holding[]>();
  const rows: Row[] = [];
  for (const h of holdings) {
    if (!h.pool) { rows.push({ key: String(h.instrumentId), h, parts: null }); continue; }
    const k = `${h.currency}:${h.symbol}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(h);
  }
  for (const [k, parts] of groups) {
    parts.sort((a, b) => (a.pool === b.pool ? 0 : a.pool === "MANUAL" ? -1 : 1));
    rows.push({ key: `group:${k}`, h: combine(parts), parts });
  }
  return rows;
}
