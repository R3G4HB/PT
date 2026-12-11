const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const inr2 = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 2 });

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const usdCompact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });

export const fmtInr = (n: number | null | undefined) => (n == null ? "-" : inr.format(n));
export const fmtInr2 = (n: number | null | undefined) => (n == null ? "-" : inr2.format(n));
export const fmtCompact = (n: number) => `₹${compact.format(n)}`;
export const fmtPct = (n: number | null | undefined) =>
  n == null ? "-" : `${n >= 0 ? "+" : ""}${(n * 100).toFixed(2)}%`;
export const fmtQty = (n: number) => new Intl.NumberFormat("en-IN", { maximumFractionDigits: 4 }).format(n);
export const gainClass = (n: number | null | undefined) =>
  n == null || n === 0 ? "text-muted" : n > 0 ? "text-gain" : "text-loss";

export interface Money {
  /** Whole units, for totals. */
  fmt: (n: number | null | undefined) => string;
  /** Two decimals, for prices. */
  fmt2: (n: number | null | undefined) => string;
  compact: (n: number) => string;
}

export function money(cur: "USD" | "INR"): Money {
  if (cur === "USD") {
    return {
      fmt: (n) => (n == null ? "-" : usd.format(n)),
      fmt2: (n) => (n == null ? "-" : usd2.format(n)),
      compact: (n) => `$${usdCompact.format(n)}`,
    };
  }
  return { fmt: fmtInr, fmt2: fmtInr2, compact: fmtCompact };
}
