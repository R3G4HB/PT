export interface Flow {
  date: string; // YYYY-MM-DD
  amount: number; // negative = money out, positive = money in
}

const DAY_MS = 86_400_000;

/** Annualised XIRR as a fraction (0.12 = 12%). Returns null when undefined. */
export function xirr(flows: Flow[]): number | null {
  if (flows.length < 2) return null;
  const hasNeg = flows.some((f) => f.amount < 0);
  const hasPos = flows.some((f) => f.amount > 0);
  if (!hasNeg || !hasPos) return null;

  const t0 = Date.parse(`${flows[0]!.date}T00:00:00Z`);
  const pts = flows.map((f) => ({
    a: f.amount,
    t: (Date.parse(`${f.date}T00:00:00Z`) - t0) / DAY_MS / 365,
  }));
  const npv = (r: number) => pts.reduce((s, p) => s + p.a / Math.pow(1 + r, p.t), 0);

  let lo = -0.9999;
  let hi = 10;
  let fLo = npv(lo);
  const fHi = npv(hi);
  if (!Number.isFinite(fLo) || !Number.isFinite(fHi) || fLo * fHi > 0) return null;

  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fMid = npv(mid);
    if (Math.abs(fMid) < 1e-7 || hi - lo < 1e-10) return mid;
    if (fLo * fMid < 0) {
      hi = mid;
    } else {
      lo = mid;
      fLo = fMid;
    }
  }
  return (lo + hi) / 2;
}
