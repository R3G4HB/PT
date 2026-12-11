import { parse } from "csv-parse/sync";
import { createHash } from "node:crypto";
import { normalizeDate } from "../domain/fy.js";
import { ASSET_CLASSES, type AssetClass, type Side } from "../domain/types.js";

export interface ParsedTxn {
  symbol: string;
  isin: string | null;
  name: string | null;
  assetClass: AssetClass;
  date: string;
  side: Side;
  qty: number;
  price: number;
  charges: number;
  externalId: string;
}

const MAX_ROWS = 50_000;

const ALIASES: Record<string, string[]> = {
  symbol: ["symbol", "tradingsymbol", "scheme_name", "scheme", "fund", "name"],
  isin: ["isin"],
  name: ["name", "scheme_name", "fund"],
  date: ["trade_date", "date", "transaction_date", "order_execution_time"],
  side: ["trade_type", "type", "transaction_type", "side", "buy/sell"],
  qty: ["quantity", "qty", "units"],
  price: ["price", "nav", "rate", "avg_price"],
  amount: ["amount", "value"],
  charges: ["charges", "brokerage"],
  exchange: ["exchange"],
  assetClass: ["asset_class"],
  tradeId: ["trade_id", "order_id", "id"],
};

function norm(h: string): string {
  return h.trim().toLowerCase().replace(/\s+/g, "_");
}

function pick(rec: Record<string, string>, field: keyof typeof ALIASES): string {
  for (const a of ALIASES[field]!) {
    const v = rec[a];
    if (v !== undefined && v.trim() !== "") return v.trim();
  }
  return "";
}

function num(s: string): number {
  return Number(s.replace(/[,₹\s]/g, ""));
}

function parseSide(s: string): Side | null {
  const v = s.toLowerCase();
  if (["buy", "b", "purchase", "sip", "switch in"].includes(v)) return "BUY";
  if (["sell", "s", "redemption", "redeem", "switch out"].includes(v)) return "SELL";
  if (["dividend", "div"].includes(v)) return "DIVIDEND";
  return null;
}

/**
 * Parses a Zerodha Console tradebook CSV (equity), or a generic CSV with
 * date / symbol / type / quantity / price columns (also works for MF).
 * Never throws on bad rows; collects per-row errors instead.
 */
export function parseTradeCsv(text: string): { rows: ParsedTxn[]; errors: string[] } {
  const errors: string[] = [];
  const rows: ParsedTxn[] = [];
  let records: Record<string, string>[];
  try {
    records = parse(text, {
      columns: (h: string[]) => h.map(norm),
      skip_empty_lines: true,
      bom: true,
      relax_column_count: true,
      trim: true,
    });
  } catch {
    return { rows, errors: ["File is not valid CSV"] };
  }
  if (records.length > MAX_ROWS) {
    return { rows, errors: [`Too many rows (max ${MAX_ROWS})`] };
  }

  const seen = new Map<string, number>();
  records.forEach((rec, i) => {
    const line = i + 2;
    const symbol = pick(rec, "symbol").toUpperCase();
    const date = normalizeDate(pick(rec, "date").slice(0, 10));
    const side = parseSide(pick(rec, "side"));
    const qty = num(pick(rec, "qty"));
    let price = num(pick(rec, "price"));
    const amount = num(pick(rec, "amount"));
    if ((!Number.isFinite(price) || price <= 0) && Number.isFinite(amount) && amount > 0 && qty > 0) {
      price = amount / qty;
    }
    const chargesRaw = pick(rec, "charges");
    const charges = chargesRaw ? num(chargesRaw) : 0;

    if (!symbol || symbol.length > 100) return void errors.push(`Row ${line}: missing symbol`);
    if (!date) return void errors.push(`Row ${line}: invalid date`);
    if (!side) return void errors.push(`Row ${line}: unknown trade type`);
    if (!Number.isFinite(qty) || qty <= 0) return void errors.push(`Row ${line}: invalid quantity`);
    if (!Number.isFinite(price) || price < 0) return void errors.push(`Row ${line}: invalid price`);
    if (!Number.isFinite(charges) || charges < 0) return void errors.push(`Row ${line}: invalid charges`);

    const isinRaw = pick(rec, "isin").toUpperCase();
    const isin = /^[A-Z0-9]{12}$/.test(isinRaw) ? isinRaw : null;
    const exchange = pick(rec, "exchange");
    const acRaw = pick(rec, "assetClass").toUpperCase();
    const assetClass: AssetClass = (ASSET_CLASSES as readonly string[]).includes(acRaw)
      ? (acRaw as AssetClass)
      : exchange
        ? "EQUITY"
        : "MF_EQUITY";

    const tradeId = pick(rec, "tradeId");
    let externalId: string;
    if (tradeId) {
      externalId = `trade:${tradeId}:${symbol}`;
    } else {
      const base = [symbol, date, side, qty, price].join("|");
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      externalId = `hash:${createHash("sha256").update(`${base}|${n}`).digest("hex").slice(0, 32)}`;
    }

    rows.push({ symbol, isin, name: null, assetClass, date, side, qty, price, charges, externalId });
  });
  return { rows, errors };
}
