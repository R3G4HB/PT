/**
 * Live quotes for foreign (USD-listed) holdings from Yahoo Finance's public chart
 * endpoint. This is an unofficial endpoint with no stability guarantee, so every
 * failure is non-fatal: the previous price simply stays in place.
 */

export interface Quote {
  price: number;
  date: string; // YYYY-MM-DD of the last regular-market trade
  currency: string;
}

export type Market = "US" | "NSE";
export type QuoteFetcher = (symbol: string, market?: Market) => Promise<Quote>;

// Letters, digits, dot and dash only. IBKR writes share classes with a space ("BRK B").
const TICKER = /^[A-Z0-9][A-Z0-9.-]{0,14}$/;

export const toYahooTicker = (symbol: string): string | null => {
  const t = symbol.trim().toUpperCase().replace(/\s+/g, "-");
  return TICKER.test(t) ? t : null;
};

// NSE symbols may contain & and - (M&M, BAJAJ-AUTO). Yahoo wants the .NS suffix.
const NSE_TICKER = /^[A-Z0-9][A-Z0-9&-]{0,19}$/;

export const toNseTicker = (symbol: string): string | null => {
  const t = symbol.trim().toUpperCase();
  return NSE_TICKER.test(t) ? `${t}.NS` : null;
};

export const yahooQuote: QuoteFetcher = async (symbol, market = "US") => {
  const ticker = market === "NSE" ? toNseTicker(symbol) : toYahooTicker(symbol);
  if (!ticker) throw new Error("Unsupported ticker");
  const res = await fetch(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=1d`,
    {
      headers: { "User-Agent": "portfolio-tracker/1.0 (personal, local)" },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!res.ok) throw new Error(`Quote request failed (${res.status})`);
  const json = (await res.json()) as {
    chart?: { result?: { meta?: { regularMarketPrice?: unknown; regularMarketTime?: unknown; currency?: unknown } }[] | null };
  };
  const meta = json.chart?.result?.[0]?.meta;
  const price = meta?.regularMarketPrice;
  const time = meta?.regularMarketTime;
  const currency = meta?.currency;
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) throw new Error("Bad quote");
  if (typeof time !== "number" || !Number.isFinite(time) || time <= 0) throw new Error("Bad quote");
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) throw new Error("Bad quote");
  return { price, date: new Date(time * 1000).toISOString().slice(0, 10), currency };
};

export type CloseFetcher = (symbol: string, date: string) => Promise<Quote>;

/**
 * Unadjusted daily close on `date`, or on the last trading day before it. Used to price
 * RSU vests at the market value on vest day.
 */
export const yahooCloseOn: CloseFetcher = async (symbol, date) => {
  const ticker = toYahooTicker(symbol);
  if (!ticker || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Unsupported ticker");
  const day = Date.parse(`${date}T00:00:00Z`) / 1000;
  const res = await fetch(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&period1=${day - 8 * 86400}&period2=${day + 2 * 86400}`,
    { headers: { "User-Agent": "portfolio-tracker/1.0 (personal, local)" }, signal: AbortSignal.timeout(10_000) },
  );
  if (!res.ok) throw new Error(`Quote request failed (${res.status})`);
  const json = (await res.json()) as {
    chart?: { result?: { meta?: { currency?: unknown }; timestamp?: unknown; indicators?: { quote?: { close?: unknown }[] } }[] | null };
  };
  const r = json.chart?.result?.[0];
  const currency = r?.meta?.currency;
  const ts = r?.timestamp;
  const close = r?.indicators?.quote?.[0]?.close;
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency) || !Array.isArray(ts) || !Array.isArray(close)) throw new Error("Bad quote");
  for (let i = Math.min(ts.length, close.length) - 1; i >= 0; i--) {
    const t = ts[i], c = close[i];
    if (typeof t !== "number" || typeof c !== "number" || !Number.isFinite(c) || c <= 0) continue;
    const d = new Date(t * 1000).toISOString().slice(0, 10);
    if (d <= date) return { price: c, date: d, currency };
  }
  throw new Error("No close for that date");
};

/** Runs `fn` over `items` with at most `limit` in flight. Never rejects: failures are returned per item. */
export async function mapLimited<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = { status: "fulfilled", value: await fn(items[i]!) };
      } catch (reason) {
        results[i] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
