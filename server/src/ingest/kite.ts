import { createHash, timingSafeEqual } from "node:crypto";

const BASE = "https://api.kite.trade";

export interface KiteHolding {
  symbol: string;
  isin: string | null;
  name: string | null;
  isMf: boolean;
  qty: number;
  avgPrice: number;
  lastPrice: number;
}

/** Access token lives in memory only: it expires daily and must not be persisted. */
let accessToken: string | null = null;

export const kiteConfig = () => ({
  apiKey: process.env.KITE_API_KEY ?? "",
  apiSecret: process.env.KITE_API_SECRET ?? "",
});

export function kiteConfigured(): boolean {
  const c = kiteConfig();
  return c.apiKey !== "" && c.apiSecret !== "";
}

export function kiteConnected(): boolean {
  return accessToken !== null;
}

export function kiteLoginUrl(): string {
  return `https://kite.zerodha.com/connect/login?v=3&api_key=${encodeURIComponent(kiteConfig().apiKey)}`;
}

export function clearKiteSession(): void {
  accessToken = null;
}

async function kiteFetch(path: string, init: RequestInit = {}): Promise<unknown> {
  const { apiKey } = kiteConfig();
  const headers: Record<string, string> = { "X-Kite-Version": "3", ...(init.headers as Record<string, string>) };
  if (accessToken) headers.Authorization = `token ${apiKey}:${accessToken}`;
  const res = await fetch(`${BASE}${path}`, { ...init, headers, signal: AbortSignal.timeout(20_000) });
  if (res.status === 403) accessToken = null; // token expired
  if (!res.ok) throw new Error(`Kite request failed (${res.status})`);
  return res.json();
}

export async function exchangeRequestToken(requestToken: string): Promise<void> {
  const { apiKey, apiSecret } = kiteConfig();
  const checksum = createHash("sha256").update(apiKey + requestToken + apiSecret).digest("hex");
  const body = new URLSearchParams({ api_key: apiKey, request_token: requestToken, checksum });
  const json = (await kiteFetch("/session/token", { method: "POST", body })) as {
    data?: { access_token?: string };
  };
  if (!json.data?.access_token) throw new Error("Kite session exchange failed");
  accessToken = json.data.access_token;
}

interface RawEq {
  tradingsymbol: string; isin?: string; quantity: number; t1_quantity?: number;
  average_price: number; last_price: number;
}
interface RawMf {
  tradingsymbol: string; fund?: string; quantity: number; average_price: number; last_price: number;
}

/** Best-effort map of NSE tradingsymbol -> company name from Kite's instruments dump. */
async function fetchEquityNames(): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  try {
    const res = await fetch(`${BASE}/instruments/NSE`, {
      headers: { "X-Kite-Version": "3", Authorization: `token ${kiteConfig().apiKey}:${accessToken}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return names;
    const { parse } = await import("csv-parse/sync");
    const rows = parse(await res.text(), { columns: true, skip_empty_lines: true, relax_column_count: true }) as Record<string, string>[];
    for (const r of rows) {
      if (r.instrument_type === "EQ" && r.tradingsymbol && r.name) names.set(r.tradingsymbol.toUpperCase(), r.name);
    }
  } catch {
    // Names are cosmetic; the ticker is shown when unavailable.
  }
  return names;
}

export async function fetchKiteHoldings(): Promise<KiteHolding[]> {
  const out: KiteHolding[] = [];
  const eq = (await kiteFetch("/portfolio/holdings")) as { data?: RawEq[] };
  const names = (eq.data ?? []).length > 0 ? await fetchEquityNames() : new Map<string, string>();
  for (const h of eq.data ?? []) {
    const qty = Number(h.quantity) + Number(h.t1_quantity ?? 0);
    if (!(qty > 0)) continue;
    out.push({
      symbol: String(h.tradingsymbol).toUpperCase(),
      isin: h.isin ? String(h.isin).toUpperCase() : null,
      name: names.get(String(h.tradingsymbol).toUpperCase()) ?? null,
      isMf: false,
      qty,
      avgPrice: Number(h.average_price),
      lastPrice: Number(h.last_price),
    });
  }
  try {
    const mf = (await kiteFetch("/mf/holdings")) as { data?: RawMf[] };
    for (const h of mf.data ?? []) {
      const qty = Number(h.quantity);
      if (!(qty > 0)) continue;
      const id = String(h.tradingsymbol).toUpperCase();
      out.push({
        symbol: id,
        isin: /^[A-Z0-9]{12}$/.test(id) ? id : null,
        name: h.fund ?? null,
        isMf: true,
        qty,
        avgPrice: Number(h.average_price),
        lastPrice: Number(h.last_price),
      });
    }
  } catch {
    // MF endpoint may be unavailable for some accounts; equity sync still succeeds.
  }
  return out;
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
