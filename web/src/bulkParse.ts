export interface BulkEntry { date: string; qty: number; price: number; fx?: number }

const lastDay = (ym: string): string => {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

const valid = (d: string) => {
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d;
};

/**
 * One purchase per line: `date, units, price[, rupees per unit]`.
 * The date is YYYY-MM-DD, or YYYY-MM for a month (taken as its last day).
 * Fields may be separated by commas, tabs or spaces, so a paste from a spreadsheet works.
 */
export function parseBulk(text: string): { entries: BulkEntry[] } | { error: string } {
  const entries: BulkEntry[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const [i, line] of lines.entries()) {
    const bad = { error: `Line ${i + 1} should look like 2026-03, 1.08, 203.68` };
    const parts = line.split(/[,\t]+|\s+/).filter(Boolean);
    if (parts.length < 3 || parts.length > 4) return bad;
    const raw = parts[0]!;
    const date = /^\d{4}-\d{2}$/.test(raw) && Number(raw.slice(5)) >= 1 && Number(raw.slice(5)) <= 12 ? lastDay(raw) : raw;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !valid(date)) return bad;
    const nums = parts.slice(1).map(Number);
    if (nums.some((n) => !Number.isFinite(n))) return bad;
    const [qty, price, fx] = nums;
    if (!(qty! > 0) || !(price! >= 0) || (fx !== undefined && !(fx > 0))) return bad;
    entries.push({ date, qty: qty!, price: price!, ...(fx ? { fx } : {}) });
  }
  return entries.length ? { entries } : { error: "Add at least one line." };
}
