/// <reference types="vite/client" />
import { supabase } from "./auth.js";

export type AssetClass =
  | "EQUITY" | "FOREIGN_EQUITY" | "MF_EQUITY" | "MF_DEBT" | "GOLD" | "SGB" | "BOND"
  | "FD" | "PPF_EPF" | "NPS" | "CRYPTO" | "OTHER";

export const ASSET_LABELS: Record<AssetClass, string> = {
  EQUITY: "Indian Stocks", FOREIGN_EQUITY: "Foreign stocks", MF_EQUITY: "Indian Mutual Funds", MF_DEBT: "Debt MF", GOLD: "Gold",
  SGB: "Sovereign Gold Bond", BOND: "Bonds", FD: "Fixed Deposit", PPF_EPF: "PPF / EPF",
  NPS: "NPS", CRYPTO: "Crypto", OTHER: "Other",
};

export const MANUAL_PRICE_CLASSES: AssetClass[] = ["FOREIGN_EQUITY", "FD", "PPF_EPF", "NPS", "GOLD", "SGB", "BOND", "CRYPTO", "OTHER"];

/** Prices typed in by hand. Foreign (non-INR) holdings are never typed: they are fetched. */
export const needsManualPrice = (h: { currency: string; price: number | null; assetClass: AssetClass }) =>
  h.currency === "INR" && (h.price == null || MANUAL_PRICE_CLASSES.includes(h.assetClass));

export interface UsdFigures {
  avgCost: number; invested: number; price: number | null; value: number | null;
  unrealized: number | null; unrealizedPct: number | null;
}
export interface Holding {
  instrumentId: number; symbol: string; name: string | null; assetClass: AssetClass;
  /** Currency this instrument's price is quoted and entered in. */
  currency: string;
  qty: number; avgCost: number; invested: number; price: number | null; priceDate: string | null;
  nativePrice: number | null;
  value: number | null; unrealized: number | null; unrealizedPct: number | null;
  usd: UsdFigures | null;
  xirr: number | null; pool: "MANUAL" | "RSU" | null; groupXirr: number | null; basis: "ledger" | "broker"; warnings: string[];
}
export interface HoldingTxn {
  id: number; date: string; side: "BUY" | "SELL" | "DIVIDEND"; qty: number;
  /** In the holding's own currency. */
  price: number; charges: number; fx: number | null; source: string; editable: boolean;
}
export interface Realized {
  symbol: string; name: string | null; buyDate: string; sellDate: string; qty: number; cost: number;
  proceeds: number; gain: number; term: "ST" | "LT"; fy: string;
}
export interface FySummary {
  fy: string; stcg: number; ltcg: number; totalGain: number;
  estimatedEquityTax: number; ltcgExemptionUsed: number;
}
export interface Portfolio {
  asOf: string; holdings: Holding[]; realized: Realized[]; taxByFy: FySummary[];
  totals: { invested: number; value: number; unrealized: number; dividends: number; xirr: number | null };
  usdInr: { rate: number; date: string } | null;
  allocation: { assetClass: AssetClass; value: number; pct: number }[];
}
export interface ImportResult { added: number; duplicates: number; skipped?: number; errors: string[]; errorCount: number }
export interface JobStatus { at: string; updated: number; failed: string[]; error: string | null }
export interface SyncStatus {
  running: boolean; intervalMinutes: number; nextRunAt: string | null;
  jobs: { foreign: JobStatus | null; indian: JobStatus | null; mf: JobStatus | null; rsu: JobStatus | null };
}
export interface RsuVest {
  id: number; date: string; units: number; withheld: number; fmv: number | null;
  costPrice: number | null; vested: boolean; inHoldings: boolean;
}
export interface RsuGrant { label: string; total: number; vested: number; remaining: number; vests: RsuVest[] }
export interface RsuPosition {
  instrumentId: number; symbol: string; name: string | null; currency: string;
  price: number | null; priceDate: string | null; fx: number | null;
  total: number; vested: number; remaining: number; inHoldings: number;
  nextVest: { date: string; units: number } | null; grants: RsuGrant[];
}
export interface RsuSummary { asOf: string; positions: RsuPosition[] }
export interface KiteStatus { configured: boolean; connected: boolean }

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, "") ?? "";
async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const { data } = await supabase?.auth.getSession() ?? { data: { session: null } };
  const headers: Record<string, string> = {};
  if (init?.body) headers["content-type"] = "application/json";
  if (data.session?.access_token) headers.authorization = `Bearer ${data.session.access_token}`;
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
  });
  if (!res.ok) throw new Error(res.status === 401 ? "Session expired or account is not authorized" : "Request failed");
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}
const send = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });

export const api = {
  backup: async () => {
    const { data } = await supabase?.auth.getSession() ?? { data: { session: null } };
    const res = await fetch(`${API_BASE}/api/export/backup.json`, { headers: data.session?.access_token ? { authorization: `Bearer ${data.session.access_token}` } : {} });
    if (!res.ok) throw new Error("Backup export failed");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "portfolio-backup.json"; a.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  },
  portfolio: () => call<Portfolio>("/api/portfolio"),
  importCsv: (content: string) => call<ImportResult>("/api/import/csv", send("POST", { content })),
  importIbkr: (content: string) => call<ImportResult>("/api/import/ibkr", send("POST", { content })),
  addTxn: (b: Record<string, unknown>) => call<{ id: number }>("/api/transactions", send("POST", b)),
  setPrice: (id: number, price: number) => call<void>(`/api/prices/${id}`, send("PUT", { price })),
  rsu: () => call<RsuSummary>("/api/rsu"),
  addRsu: (b: { symbol: string; name?: string; currency: string; grant: string; vests: { date: string; units: number; withheld?: number; fmv?: number }[] }) =>
    call<{ added: number; inHoldings: number; pending: string[] }>("/api/rsu", send("POST", b)),
  updateRsu: (id: number, b: { date?: string; units?: number; withheld?: number; fmv?: number | null }) => call<void>(`/api/rsu/${id}`, send("PUT", b)),
  deleteRsu: (id: number) => call<void>(`/api/rsu/${id}`, send("DELETE")),
  addTxnBulk: (b: { symbol: string; currency: string; pool: "MANUAL" | "RSU"; side?: "BUY" | "SELL"; entries: { date: string; qty: number; price: number; fx?: number }[] }) =>
    call<{ added: number; duplicates: number }>("/api/transactions/bulk", send("POST", b)),
  holdingTxns: (instrumentId: number) =>
    call<{ symbol: string; currency: string; rows: HoldingTxn[] }>(`/api/instruments/${instrumentId}/transactions`),
  updateTxn: (id: number, b: { date?: string; qty?: number; price?: number; charges?: number; fx?: number }) =>
    call<void>(`/api/transactions/${id}`, send("PUT", b)),
  deleteTxn: (id: number) => call<void>(`/api/transactions/${id}`, send("DELETE")),
  syncStatus: () => call<SyncStatus>("/api/sync/status"),
  syncAll: () => call<SyncStatus>("/api/sync/all", send("POST")),
  syncAmfi: () => call<{ updated: number }>("/api/sync/amfi", send("POST")),
  kiteStatus: () => call<KiteStatus>("/api/kite/status"),
  kiteLogin: () => call<{ url: string }>("/api/kite/login"),
  kiteSync: () => call<{ holdings: number }>("/api/kite/sync", send("POST")),
  kiteLogout: () => call<void>("/api/kite/logout", send("POST")),
  addAction: (b: { instrumentId: number; date: string; factor: number; note?: string }) =>
    call<{ id: number }>("/api/corporate-actions", send("POST", b)),
};
