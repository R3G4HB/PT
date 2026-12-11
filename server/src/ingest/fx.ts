/** Exchange rates to INR, used to convert foreign-currency broker data at import time. */

/** currency -> [date, INR per 1 unit], sorted by date ascending. */
export type RateTable = Map<string, [string, number][]>;

export type RangeFetcher = (currency: string, start: string, end: string) => Promise<[string, number][]>;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const CURRENCY = /^[A-Z]{3}$/;

/** Frankfurter publishes ECB reference rates (business days only). Only a currency code and dates are sent. */
export const frankfurterRange: RangeFetcher = async (currency, start, end) => {
  if (!CURRENCY.test(currency)) throw new Error("Invalid currency");
  const url = `https://api.frankfurter.dev/v1/${start}..${end}?base=${currency}&symbols=INR`;
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`FX request failed (${res.status})`);
  const json = (await res.json()) as { rates?: Record<string, { INR?: unknown }> };
  const out: [string, number][] = [];
  for (const [date, r] of Object.entries(json.rates ?? {})) {
    const v = r?.INR;
    if (ISO_DATE.test(date) && typeof v === "number" && Number.isFinite(v) && v > 0) out.push([date, v]);
  }
  return out.sort((a, b) => a[0].localeCompare(b[0]));
};

function daysBefore(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

/**
 * Fetches one range per currency. The start is padded by 7 days so a weekend or
 * holiday at the start still resolves to the previous business day's rate.
 * Nothing is cached: past rates never change, so re-fetching is deterministic.
 */
export async function loadRates(
  ranges: Map<string, { min: string; max: string }>,
  fetcher: RangeFetcher = frankfurterRange,
): Promise<RateTable> {
  const table: RateTable = new Map();
  for (const [currency, { min, max }] of ranges) {
    table.set(currency, await fetcher(currency, daysBefore(min, 7), max));
  }
  return table;
}

/** INR per unit of `currency` on `date`, using the latest published rate on or before it. */
export function rateOn(table: RateTable, currency: string, date: string): number {
  if (currency === "INR") return 1;
  const rows = table.get(currency) ?? [];
  let found: number | null = null;
  for (const [d, rate] of rows) {
    if (d > date) break;
    found = rate;
  }
  if (found === null) throw new Error(`No exchange rate for ${currency} on ${date}`);
  return found;
}

export interface LatestRate {
  rate: number; // INR per 1 unit
  date: string;
}
export type LatestRates = (currencies: string[]) => Promise<Record<string, LatestRate>>;

const OK_TTL_MS = 60 * 60 * 1000;
const FAIL_TTL_MS = 60 * 1000;
const cache = new Map<string, { value: LatestRate | null; at: number; ok: boolean }>();

async function fetchLatest(currency: string): Promise<LatestRate> {
  if (!CURRENCY.test(currency)) throw new Error("Invalid currency");
  const res = await fetch(`https://api.frankfurter.dev/v1/latest?base=${currency}&symbols=INR`, {
    signal: AbortSignal.timeout(5_000),
  });
  if (!res.ok) throw new Error(`FX request failed (${res.status})`);
  const json = (await res.json()) as { date?: unknown; rates?: { INR?: unknown } };
  const rate = json.rates?.INR;
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) throw new Error("Bad FX response");
  if (typeof json.date !== "string" || !ISO_DATE.test(json.date)) throw new Error("Bad FX response");
  return { rate, date: json.date };
}

/**
 * Latest published INR rate per currency. Cached for an hour; a failure is cached
 * for a minute so an offline machine does not retry on every page load, and the
 * last good value (if any) is still returned. Missing currencies are omitted.
 */
export const latestRates: LatestRates = async (currencies) => {
  const out: Record<string, LatestRate> = {};
  await Promise.all(
    currencies.map(async (c) => {
      const now = Date.now();
      const hit = cache.get(c);
      if (hit && now - hit.at < (hit.ok ? OK_TTL_MS : FAIL_TTL_MS)) {
        if (hit.value) out[c] = hit.value;
        return;
      }
      try {
        const value = await fetchLatest(c);
        cache.set(c, { value, at: now, ok: true });
        out[c] = value;
      } catch {
        cache.set(c, { value: hit?.value ?? null, at: now, ok: false });
        if (hit?.value) out[c] = hit.value;
      }
    }),
  );
  return out;
};
