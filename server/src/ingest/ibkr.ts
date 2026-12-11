import { parse } from "csv-parse/sync";
import { createHash } from "node:crypto";
import { normalizeDate } from "../domain/fy.js";
import type { Side } from "../domain/types.js";
import { rateOn, type RateTable } from "./fx.js";

/** A trade in its original currency, before conversion to INR. */
export interface IbkrTrade {
  symbol: string;
  isin: string | null;
  name: string | null;
  currency: string;
  date: string;
  side: Side;
  qty: number;
  price: number;
  charges: number;
  externalId: string;
}

export interface IbkrParse {
  trades: IbkrTrade[];
  errors: string[];
  /** Rows ignored on purpose (options, futures, forex, cash). */
  skipped: number;
}

const MAX_ROWS = 50_000;

// Headers are compared with everything except letters and digits removed,
// e.g. "Buy/Sell" -> "buysell", "T. Price" -> "tprice".
const ALIASES: Record<string, string[]> = {
  symbol: ["symbol"],
  isin: ["isin"],
  name: ["description", "securityname"],
  assetClass: ["assetclass", "assetcategory"],
  currency: ["currencyprimary", "currency"],
  date: ["tradedate", "datetime", "date", "datetimetradedate"],
  side: ["buysell", "side"],
  qty: ["quantity", "qty"],
  price: ["tradeprice", "tprice"],
  commission: ["ibcommission", "commission", "commfee"],
  tradeId: ["tradeid", "transactionid", "ibexecid"],
};

const normHeader = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

function pick(rec: Record<string, string>, field: keyof typeof ALIASES): string {
  for (const a of ALIASES[field]!) {
    const v = rec[a];
    if (v !== undefined && v.trim() !== "") return v.trim();
  }
  return "";
}

function parseDate(raw: string): string | null {
  const compact = /^(\d{4})(\d{2})(\d{2})/.exec(raw); // 20240301 or 20240301;093000
  return normalizeDate(compact ? `${compact[1]}-${compact[2]}-${compact[3]}` : raw.slice(0, 10));
}

const STOCK_CLASSES = new Set(["", "STK", "STOCK", "STOCKS"]);

/** Safe-to-show description of the first non-empty row, to help diagnose a wrong file. */
function describeColumns(rows: string[][]): string {
  const first = rows.find((r) => r.some((c) => c !== ""));
  if (!first) return "";
  return first.slice(0, 15).map((c) => c.slice(0, 30)).join(" | ");
}

/**
 * Parses IBKR trade exports: a Flex Query CSV (plain, or with HEADER/DATA section
 * codes) or an Activity Statement CSV (Trades section). The header row is located
 * by its Symbol and Quantity columns, so title rows above it are fine.
 * Only stocks and ETFs are imported. Never throws on bad rows.
 */
export function parseIbkrTrades(text: string): IbkrParse {
  const out: IbkrParse = { trades: [], errors: [], skipped: 0 };
  let rows: string[][];
  try {
    rows = parse(text, { bom: true, skip_empty_lines: true, relax_column_count: true, trim: true });
  } catch {
    out.errors.push("File is not valid CSV");
    return out;
  }
  if (rows.length === 0) {
    out.errors.push("File is empty");
    return out;
  }
  if (rows.length > MAX_ROWS) {
    out.errors.push(`Too many rows (max ${MAX_ROWS})`);
    return out;
  }

  let h = -1;
  for (let i = 0; i < Math.min(rows.length, 200); i++) {
    const n = rows[i]!.map(normHeader);
    if (n.includes("symbol") && (n.includes("quantity") || n.includes("qty"))) { h = i; break; }
  }
  if (h < 0) {
    const cols = describeColumns(rows);
    out.errors.push(
      `No trades table found: expected columns named Symbol and Quantity. ${cols ? `The first row of your file has: ${cols}. ` : ""}Export a Flex Query of type Trades as CSV, or an Activity Statement that includes Trades.`,
    );
    return out;
  }

  const headerCells = rows[h]!;
  const header = headerCells.map(normHeader);
  if (!ALIASES.price!.some((a) => header.includes(a))) {
    out.errors.push(
      'No trade price column found. Add the field "Trade Price" to your Flex Query (this file has: ' +
        headerCells.slice(0, 20).map((c) => c.slice(0, 30)).join(" | ") + "). Nothing was imported.",
    );
    return out;
  }
  const c0 = (headerCells[0] ?? "").toLowerCase();
  const c1 = (headerCells[1] ?? "").toLowerCase();
  const discriminator = header.indexOf("datadiscriminator");

  // Which rows after the header are data rows.
  const MARKERS = new Set(["BOF", "BOA", "BOS", "EOS", "EOA", "EOF"]);
  let isData: (r: string[]) => boolean = (r) => !MARKERS.has((r[0] ?? "").toUpperCase());
  if (c0 === "header") {
    const section = headerCells[1] ?? ""; // Flex export with section codes
    isData = (r) => r[0]?.toUpperCase() === "DATA" && r[1] === section;
  } else if (c1 === "header") {
    const sheet = headerCells[0] ?? ""; // Activity Statement: "Trades,Header,..." / "Trades,Data,..."
    isData = (r) =>
      r[0] === sheet && (r[1] ?? "").toLowerCase() === "data" && (discriminator < 0 || ["Order", "Trade"].includes(r[discriminator] ?? ""));
  }

  const seen = new Map<string, number>();
  for (let i = h + 1; i < rows.length; i++) {
    const r = rows[i]!;
    if (!isData(r)) continue;
    const rec: Record<string, string> = {};
    header.forEach((k, j) => { if (!(k in rec)) rec[k] = r[j] ?? ""; });
    const fail = (msg: string) => void out.errors.push(`Row ${i + 1}: ${msg}`);

    const symbolRaw = pick(rec, "symbol");
    if (symbolRaw.toLowerCase() === "symbol") continue; // repeated header row

    if (!STOCK_CLASSES.has(pick(rec, "assetClass").toUpperCase())) { out.skipped++; continue; }

    const symbol = symbolRaw.toUpperCase();
    const currency = pick(rec, "currency").toUpperCase();
    const date = parseDate(pick(rec, "date"));
    const sideRaw = pick(rec, "side").toUpperCase();
    const signedQty = Number(pick(rec, "qty").replace(/,/g, ""));
    const qty = Math.abs(signedQty);
    const price = Number(pick(rec, "price").replace(/,/g, ""));
    const commRaw = pick(rec, "commission");
    const charges = commRaw ? Math.abs(Number(commRaw.replace(/,/g, ""))) : 0;

    if (!symbol || symbol.length > 50) { fail("missing symbol"); continue; }
    if (!/^[A-Z]{3}$/.test(currency)) { fail("missing or invalid currency"); continue; }
    if (!date) { fail("invalid date"); continue; }
    // Activity Statements have no Buy/Sell column: the sign of the quantity says which.
    const side: Side | null = sideRaw
      ? sideRaw.startsWith("BUY") || sideRaw === "BOT" ? "BUY" : sideRaw.startsWith("SELL") || sideRaw === "SLD" ? "SELL" : null
      : signedQty > 0 ? "BUY" : signedQty < 0 ? "SELL" : null;
    if (!side) { fail("unknown Buy/Sell value"); continue; }
    if (!Number.isFinite(qty) || qty <= 0) { fail("invalid quantity"); continue; }
    if (!Number.isFinite(price) || price <= 0) { fail("invalid or zero price"); continue; }
    if (!Number.isFinite(charges)) { fail("invalid commission"); continue; }

    const isinRaw = pick(rec, "isin").toUpperCase();
    const isin = /^[A-Z0-9]{12}$/.test(isinRaw) ? isinRaw : null;

    const tradeId = pick(rec, "tradeId");
    let externalId: string;
    if (tradeId) {
      externalId = `ibkr:${tradeId}`;
    } else {
      const base = [symbol, currency, date, side, qty, price].join("|");
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      externalId = `ibkr-hash:${createHash("sha256").update(`${base}|${n}`).digest("hex").slice(0, 32)}`;
    }
    out.trades.push({ symbol, isin, name: pick(rec, "name") || null, currency, date, side, qty, price, charges, externalId });
  }
  return out;
}

/** Date range of trades per currency, for fetching exchange rates. */
export function currencyRanges(trades: IbkrTrade[]): Map<string, { min: string; max: string }> {
  const ranges = new Map<string, { min: string; max: string }>();
  for (const t of trades) {
    if (t.currency === "INR") continue;
    const r = ranges.get(t.currency);
    if (!r) ranges.set(t.currency, { min: t.date, max: t.date });
    else {
      if (t.date < r.min) r.min = t.date;
      if (t.date > r.max) r.max = t.date;
    }
  }
  return ranges;
}

/** Converts price and commission to INR at the rate on the trade date. Throws if a rate is missing. */
export function toInr(t: IbkrTrade, rates: RateTable): { price: number; charges: number; fx: number } {
  const fx = rateOn(rates, t.currency, t.date);
  return { price: t.price * fx, charges: t.charges * fx, fx };
}
