import { createContext, useContext } from "react";
import type { Holding } from "./api";
import { money, type Money } from "./format";

export type Currency = "USD" | "INR";

/** The currency foreign holdings are shown in. Rupee holdings are always shown in INR. */
export const CurrencyContext = createContext<Currency>("USD");
export const useCurrency = () => useContext(CurrencyContext);

const KEY = "currency";
export const loadCurrency = (): Currency => (localStorage.getItem(KEY) === "INR" ? "INR" : "USD");
export const saveCurrency = (c: Currency) => localStorage.setItem(KEY, c);

export const isForeign = (h: Holding) => h.currency !== "INR";

export interface HoldingView {
  /** Currency these figures are in. */
  cur: Currency;
  m: Money;
  avgCost: number | null;
  invested: number | null;
  price: number | null;
  value: number | null;
  unrealized: number | null;
  pct: number | null;
}

/** Figures for one holding: USD only for foreign holdings when USD is selected and available. */
export function holdingView(h: Holding, want: Currency): HoldingView {
  const u = h.usd;
  if (want === "USD" && isForeign(h) && u) {
    return { cur: "USD", m: money("USD"), avgCost: u.avgCost, invested: u.invested, price: u.price, value: u.value, unrealized: u.unrealized, pct: u.unrealizedPct };
  }
  return { cur: "INR", m: money("INR"), avgCost: h.avgCost, invested: h.invested, price: h.price, value: h.value, unrealized: h.unrealized, pct: h.unrealizedPct };
}
