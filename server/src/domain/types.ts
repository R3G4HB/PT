export const ASSET_CLASSES = [
  "EQUITY", // stocks and equity ETFs
  "FOREIGN_EQUITY", // overseas stocks/ETFs (e.g. via IBKR), stored in INR
  "MF_EQUITY",
  "MF_DEBT",
  "GOLD",
  "SGB",
  "BOND",
  "FD",
  "PPF_EPF",
  "NPS",
  "CRYPTO",
  "OTHER",
] as const;
export type AssetClass = (typeof ASSET_CLASSES)[number];

export const SIDES = ["BUY", "SELL", "DIVIDEND"] as const;
export type Side = (typeof SIDES)[number];

/** Asset classes whose price is entered by hand (no market feed). */
export const MANUAL_CLASSES: readonly AssetClass[] = ["FD", "PPF_EPF", "NPS", "OTHER"];

export interface Txn {
  id: number;
  instrumentId: number;
  date: string; // YYYY-MM-DD
  side: Side;
  qty: number;
  price: number;
  charges: number;
  /** INR per 1 unit of the instrument's currency on the trade date. Null for INR instruments. */
  fx?: number | null;
}

export interface CorporateAction {
  instrumentId: number;
  date: string; // ex-date
  /** Units after / units before. 1:5 split => 5, 1:1 bonus => 2. */
  factor: number;
}

export interface Lot {
  buyTxnId: number;
  date: string;
  qty: number;
  costPerUnit: number; // includes buy charges
}

export type Term = "ST" | "LT";

export interface RealizedRow {
  instrumentId: number;
  sellTxnId: number;
  buyDate: string;
  sellDate: string;
  qty: number;
  cost: number;
  proceeds: number;
  gain: number;
  term: Term;
  fy: string;
}
