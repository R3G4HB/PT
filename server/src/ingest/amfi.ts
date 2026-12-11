export interface AmfiNav {
  isin: string;
  name: string;
  nav: number;
  date: string; // YYYY-MM-DD
}

const MONTHS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

function parseDate(s: string): string | null {
  const m = /^(\d{2})-([A-Za-z]{3})-(\d{4})$/.exec(s.trim());
  const mon = m ? MONTHS[m[2]!.toLowerCase()] : undefined;
  return m && mon ? `${m[3]}-${mon}-${m[1]}` : null;
}

/**
 * Parses AMFI NAVAll.txt. NAV and date are the last two columns in both the old
 * layout (code;isin1;isin2;name;nav;date) and the current one
 * (code;isin1;isin2;name;plan;option;nav;date).
 */
export function parseNavAll(text: string): AmfiNav[] {
  const out: AmfiNav[] = [];
  for (const line of text.split(/\r?\n/)) {
    const p = line.split(";");
    if (p.length < 6) continue;
    const nav = Number(p[p.length - 2]);
    const date = parseDate(p[p.length - 1]!);
    if (!Number.isFinite(nav) || nav <= 0 || !date) continue;
    for (const isin of [p[1], p[2]]) {
      const i = isin?.trim().toUpperCase();
      if (i && /^[A-Z0-9]{12}$/.test(i)) out.push({ isin: i, name: p[3]!.trim(), nav, date });
    }
  }
  return out;
}

export async function fetchNavAll(): Promise<AmfiNav[]> {
  const res = await fetch("https://portal.amfiindia.com/spages/NAVAll.txt", {
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`AMFI responded ${res.status}`);
  const navs = parseNavAll(await res.text());
  // An empty parse means the layout changed again. Fail loudly rather than report "0 updated".
  if (navs.length === 0) throw new Error("AMFI file had no recognisable NAV rows");
  return navs;
}
