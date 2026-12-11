import { addMonths, fyOf } from "./fy.js";
import type { AssetClass, CorporateAction, Lot, RealizedRow, Term, Txn } from "./types.js";

/**
 * Months after which a gain becomes long-term. Approximate defaults for
 * individuals; verify against current law and edit as rules change.
 */
export const LONG_TERM_MONTHS: Record<AssetClass, number> = {
  EQUITY: 12,
  FOREIGN_EQUITY: 24, // unlisted-share style holding period; verify against current law
  MF_EQUITY: 12,
  MF_DEBT: 24,
  GOLD: 24,
  SGB: 12,
  BOND: 12,
  FD: 12,
  PPF_EPF: 12,
  NPS: 12,
  CRYPTO: 12,
  OTHER: 24,
};

export interface FifoResult {
  lots: Lot[];
  realized: RealizedRow[];
  errors: string[];
}

type Event =
  | { kind: "action"; date: string; rank: 0; factor: number }
  | { kind: "txn"; date: string; rank: 1 | 2; txn: Txn };

/**
 * FIFO matching for one instrument. Corporate actions (split/bonus) rescale
 * open lots; the original purchase date is kept for holding-period purposes
 * (simplification for bonus shares).
 */
export function runFifo(
  txns: Txn[],
  actions: CorporateAction[],
  assetClass: AssetClass,
): FifoResult {
  const events: Event[] = [
    ...actions.map((a): Event => ({ kind: "action", date: a.date, rank: 0, factor: a.factor })),
    ...txns
      .filter((t) => t.side !== "DIVIDEND")
      .map((t): Event => ({ kind: "txn", date: t.date, rank: t.side === "BUY" ? 1 : 2, txn: t })),
  ];
  events.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      a.rank - b.rank ||
      (a.kind === "txn" && b.kind === "txn" ? a.txn.id - b.txn.id : 0),
  );

  const lots: Lot[] = [];
  const realized: RealizedRow[] = [];
  const errors: string[] = [];
  const ltMonths = LONG_TERM_MONTHS[assetClass];

  for (const ev of events) {
    if (ev.kind === "action") {
      for (const lot of lots) {
        lot.qty *= ev.factor;
        lot.costPerUnit /= ev.factor;
      }
      continue;
    }
    const t = ev.txn;
    if (t.side === "BUY") {
      lots.push({
        buyTxnId: t.id,
        date: t.date,
        qty: t.qty,
        costPerUnit: (t.qty * t.price + t.charges) / t.qty,
      });
      continue;
    }
    // SELL
    let remaining = t.qty;
    const netProceedsPerUnit = (t.qty * t.price - t.charges) / t.qty;
    while (remaining > 1e-9 && lots.length > 0) {
      const lot = lots[0]!;
      const take = Math.min(lot.qty, remaining);
      const cost = take * lot.costPerUnit;
      const proceeds = take * netProceedsPerUnit;
      const term: Term = t.date > addMonths(lot.date, ltMonths) ? "LT" : "ST";
      realized.push({
        instrumentId: t.instrumentId,
        sellTxnId: t.id,
        buyDate: lot.date,
        sellDate: t.date,
        qty: take,
        cost,
        proceeds,
        gain: proceeds - cost,
        term,
        fy: fyOf(t.date),
      });
      lot.qty -= take;
      remaining -= take;
      if (lot.qty <= 1e-9) lots.shift();
    }
    if (remaining > 1e-9) {
      errors.push(
        `Sell on ${t.date} exceeds available units by ${remaining.toFixed(4)} (missing buy history or corporate action?)`,
      );
    }
  }
  return { lots, realized, errors };
}
