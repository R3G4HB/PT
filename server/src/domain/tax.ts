import type { AssetClass, RealizedRow } from "./types.js";

/**
 * Rules for listed equity / equity-oriented MF. These change often, so they
 * live in data, keyed by effective date. Verify before relying on them.
 */
export const EQUITY_CLASSES: readonly AssetClass[] = ["EQUITY", "MF_EQUITY"];
const REGIME_CHANGE = "2024-07-23"; // sales on/after use the newer rates

const PRE = { stcg: 0.15, ltcg: 0.1 };
const POST = { stcg: 0.2, ltcg: 0.125 };

export function ltcgExemption(fy: string): number {
  return Number(fy.slice(0, 4)) >= 2024 ? 125_000 : 100_000;
}

export interface FySummary {
  fy: string;
  stcg: number;
  ltcg: number;
  /** All asset classes, before any set-off. */
  totalGain: number;
  /** Equity-oriented only. Excludes surcharge, 4% cess and carried-forward losses. */
  estimatedEquityTax: number;
  ltcgExemptionUsed: number;
}

function net(a: number, b: number): [number, number] {
  if (a < 0) return [0, b + a];
  if (b < 0) return [a + b, 0];
  return [a, b];
}

export function summarizeByFy(
  rows: RealizedRow[],
  classOf: (instrumentId: number) => AssetClass,
): FySummary[] {
  const byFy = new Map<string, RealizedRow[]>();
  for (const r of rows) {
    const list = byFy.get(r.fy) ?? [];
    list.push(r);
    byFy.set(r.fy, list);
  }

  const out: FySummary[] = [];
  for (const [fy, list] of byFy) {
    let stPre = 0, stPost = 0, ltPre = 0, ltPost = 0;
    let st = 0, lt = 0, total = 0;
    for (const r of list) {
      total += r.gain;
      if (r.term === "ST") st += r.gain; else lt += r.gain;
      if (!EQUITY_CLASSES.includes(classOf(r.instrumentId))) continue;
      const post = r.sellDate >= REGIME_CHANGE;
      if (r.term === "ST") { if (post) stPost += r.gain; else stPre += r.gain; }
      else if (post) ltPost += r.gain;
      else ltPre += r.gain;
    }
    // Set-off within each term, then short-term loss against long-term gains.
    [stPre, stPost] = net(stPre, stPost);
    [ltPre, ltPost] = net(ltPre, ltPost);
    const stLoss = Math.min(0, stPre + stPost);
    if (stLoss < 0) {
      stPre = Math.max(stPre, 0);
      stPost = Math.max(stPost, 0);
      [ltPre, ltPost] = net(ltPre + stLoss, ltPost);
    }
    stPre = Math.max(stPre, 0);
    stPost = Math.max(stPost, 0);
    ltPre = Math.max(ltPre, 0);
    ltPost = Math.max(ltPost, 0);

    const exemption = Math.min(ltcgExemption(fy), ltPre + ltPost);
    const fromPre = Math.min(exemption, ltPre);
    const taxableLtPre = ltPre - fromPre;
    const taxableLtPost = ltPost - (exemption - fromPre);

    const tax =
      stPre * PRE.stcg + stPost * POST.stcg + taxableLtPre * PRE.ltcg + taxableLtPost * POST.ltcg;

    out.push({
      fy,
      stcg: st,
      ltcg: lt,
      totalGain: total,
      estimatedEquityTax: Math.round(tax),
      ltcgExemptionUsed: exemption,
    });
  }
  return out.sort((a, b) => b.fy.localeCompare(a.fy));
}
