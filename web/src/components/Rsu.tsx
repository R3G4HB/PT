import { useState, type FormEvent } from "react";
import { api, type RsuGrant, type RsuPosition, type RsuVest } from "../api";
import { useCurrency, type Currency } from "../currency";
import { fmtQty, money } from "../format";
import { btn, btnPrimary, Card, input } from "./ui";

/** Value of `units` of a position, in the display currency. Null when the price or rate is unknown. */
function worth(p: RsuPosition, units: number, want: Currency): { text: string; usd: boolean } | null {
  if (p.price == null) return null;
  if (want === "USD" && p.currency === "USD") return { text: money("USD").fmt(units * p.price), usd: true };
  if (p.fx == null) return null;
  return { text: money("INR").fmt(units * p.price * p.fx), usd: false };
}

function Block({ label, units, value, tone, note }: { label: string; units: number; value: string | null; tone: string; note?: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4" style={{ borderTop: `3px solid var(${tone})` }}>
      <div className="text-xs text-muted">{label}</div>
      <div className="num mt-1 text-2xl font-semibold" style={{ color: `var(${tone})` }}>{fmtQty(units)}<span className="ml-1 text-sm font-normal text-muted">units</span></div>
      <div className="num mt-0.5 text-sm">{value ?? <span className="text-muted">No price yet</span>}</div>
      {note && <div className="mt-1 text-xs text-muted">{note}</div>}
    </div>
  );
}

function VestRow({ v, onChange }: { v: RsuVest; onChange: () => void }) {
  const [editing, setEditing] = useState(false);
  const [date, setDate] = useState(v.date);
  const [units, setUnits] = useState(String(v.units));
  const [withheld, setWithheld] = useState(String(v.withheld));
  const [fmv, setFmv] = useState(v.fmv == null ? "" : String(v.fmv));
  const [err, setErr] = useState(false);

  const save = async () => {
    const n = Number(units), w = Number(withheld || 0), p = fmv.trim() === "" ? null : Number(fmv);
    if (!(n > 0) || !(w >= 0) || w >= n || (p !== null && !(p > 0)) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return setErr(true);
    try { await api.updateRsu(v.id, { date, units: n, withheld: w, fmv: p }); setEditing(false); setErr(false); onChange(); } catch { setErr(true); }
  };
  const remove = async () => {
    if (!window.confirm(`Delete the ${v.date} vest of ${fmtQty(v.units)} units?`)) return;
    try { await api.deleteRsu(v.id); onChange(); } catch { setErr(true); }
  };

  return (
    <tr className="border-t border-line">
      <td className="py-2 pr-3">
        {editing ? <input className={`${input} w-40 ${err ? "border-loss" : ""}`} type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Vest date" /> : v.date}
      </td>
      <td className="px-3 text-right">
        {editing ? <input className={`${input} w-24 text-right ${err ? "border-loss" : ""}`} inputMode="decimal" value={units} onChange={(e) => setUnits(e.target.value)} aria-label="Units" /> : fmtQty(v.units)}
      </td>
      <td className="px-3 text-right">
        {editing ? <input className={`${input} w-20 text-right ${err ? "border-loss" : ""}`} inputMode="decimal" value={withheld} onChange={(e) => setWithheld(e.target.value)} aria-label="Units withheld for tax" /> : v.withheld > 0 ? fmtQty(v.withheld) : <span className="text-muted">-</span>}
      </td>
      <td className="px-3 text-right">
        {editing ? <input className={`${input} w-24 text-right ${err ? "border-loss" : ""}`} inputMode="decimal" value={fmv} onChange={(e) => setFmv(e.target.value)} placeholder="market" aria-label="Vest-day price" />
          : v.costPrice != null ? `${v.costPrice.toFixed(2)}${v.fmv != null ? "" : " *"}` : <span className="text-muted">-</span>}
      </td>
      <td className="px-3">
        <span className="rounded-full px-2 py-0.5 text-[11px] font-medium" style={{
          color: `var(${v.inHoldings ? "--color-gain" : v.vested ? "--color-warn" : "--color-accent"})`,
          background: `color-mix(in srgb, var(${v.inHoldings ? "--color-gain" : v.vested ? "--color-warn" : "--color-accent"}) 14%, transparent)`,
        }}>{v.inHoldings ? "In Holdings" : v.vested ? "Pricing..." : "Upcoming"}</span>
      </td>
      <td className="pl-3 text-right">
        <span className="inline-flex gap-1">
          {editing ? (
            <>
              <button className={btnPrimary} onClick={() => void save()}>Save</button>
              <button className={btn} onClick={() => { setEditing(false); setDate(v.date); setUnits(String(v.units)); setWithheld(String(v.withheld)); setFmv(v.fmv == null ? "" : String(v.fmv)); setErr(false); }}>Cancel</button>
            </>
          ) : (
            <>
              <button className={btn} onClick={() => setEditing(true)}>Edit</button>
              <button className={`${btn} text-loss`} onClick={() => void remove()}>Delete</button>
            </>
          )}
        </span>
      </td>
    </tr>
  );
}

function Grant({ g, onChange }: { g: RsuGrant; onChange: () => void }) {
  const pct = g.total > 0 ? (g.vested / g.total) * 100 : 0;
  return (
    <div className="rounded-lg border border-line p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="text-sm font-semibold">{g.label}</h4>
        <span className="num text-xs text-muted">{fmtQty(g.vested)} of {fmtQty(g.total)} vested · {fmtQty(g.remaining)} to go</span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line" role="img" aria-label={`${pct.toFixed(0)}% vested`}>
        <div className="h-full rounded-full bg-gain" style={{ width: `${pct}%` }} />
      </div>
      <div className="mt-2 overflow-x-auto">
        <table className="num w-full text-sm">
          <thead className="text-left text-xs text-muted">
            <tr><th className="py-1 pr-3 font-medium">Vest date</th><th className="px-3 text-right font-medium">Units</th><th className="px-3 text-right font-medium">Tax withheld</th><th className="px-3 text-right font-medium">Cost / share</th><th className="px-3 font-medium">Status</th><th /></tr>
          </thead>
          <tbody>{g.vests.map((v) => <VestRow key={v.id} v={v} onChange={onChange} />)}</tbody>
        </table>
      </div>
    </div>
  );
}

export function Position({ p, onChange }: { p: RsuPosition; onChange: () => void }) {
  const want = useCurrency();
  const label = p.name ?? p.symbol;
  const tot = worth(p, p.total, want), ves = worth(p, p.vested, want), rem = worth(p, p.remaining, want);
  return (
    <Card title={`${label}${p.name ? ` (${p.symbol})` : ""}`}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Block label="Total granted" units={p.total} value={tot?.text ?? null} tone="--color-accent" />
        <Block label="Vested" units={p.vested} value={ves?.text ?? null} tone="--color-gain" note={`${fmtQty(p.inHoldings)} after tax now in Holdings`} />
        <Block
          label="Remaining"
          units={p.remaining}
          value={rem?.text ?? null}
          tone="--color-warn"
          note={p.nextVest ? `Next: ${fmtQty(p.nextVest.units)} on ${p.nextVest.date}` : "Nothing left to vest"}
        />
      </div>
      <p className="mt-2 text-xs text-muted">
        {p.price != null ? `Price ${money(p.currency === "USD" ? "USD" : "INR").fmt2(p.price)}${p.priceDate ? ` as of ${p.priceDate}` : ""}.` : "No price yet. Use Update prices."}
        {" "}Values are at today's price. Vested shares are in Holdings, costed at the price on vest day (* = market close, fetched automatically).
      </p>
      <div className="mt-4 space-y-3">{p.grants.map((g) => <Grant key={g.label} g={g} onChange={onChange} />)}</div>
    </Card>
  );
}

type VestInput = { date: string; units: number; withheld?: number; fmv?: number };

/** One vest per line: `date, units[, tax-withheld units[, price on vest day]]`. */
function parseVests(text: string): { vests: VestInput[] } | { error: string } {
  const vests: VestInput[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const [i, line] of lines.entries()) {
    const bad = { error: `Line ${i + 1} should look like 2027-01-15, 25, 9, 152.30` };
    const parts = line.split(/[,\t]+|\s+/).filter(Boolean);
    if (parts.length < 2 || parts.length > 4 || !/^\d{4}-\d{2}-\d{2}$/.test(parts[0]!)) return bad;
    const nums = parts.slice(1).map(Number);
    if (nums.some((n) => !Number.isFinite(n) || n < 0)) return bad;
    const [units, withheld, fmv] = nums;
    if (!(units! > 0) || (withheld !== undefined && withheld >= units!) || (fmv !== undefined && !(fmv > 0))) return bad;
    vests.push({ date: parts[0]!, units: units!, ...(withheld ? { withheld } : {}), ...(fmv ? { fmv } : {}) });
  }
  return vests.length ? { vests } : { error: "Add at least one vest." };
}

export function AddForm({ onChange }: { onChange: () => void }) {
  const [f, setF] = useState({ symbol: "", name: "", currency: "USD", grant: "", vests: "" });
  const [msg, setMsg] = useState("");
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseVests(f.vests);
    if (!f.symbol.trim()) return setMsg("Enter the ticker.");
    if ("error" in parsed) return setMsg(parsed.error);
    try {
      const r = await api.addRsu({ symbol: f.symbol.trim(), name: f.name.trim() || undefined, currency: f.currency, grant: f.grant.trim() || "Grant", vests: parsed.vests });
      setMsg(`Added ${r.added} vest${r.added > 1 ? "s" : ""}. ${r.inHoldings} moved into Holdings${r.pending.length ? `, ${r.pending.length} waiting for a price (retried automatically)` : ""}.`);
      setF({ ...f, grant: "", vests: "" });
      onChange();
    } catch { setMsg("Could not save. Check the dates and units."); }
  };

  return (
    <Card title="Add RSU vests">
      <form onSubmit={submit} className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <label className="block text-xs text-muted">Ticker<input className={`${input} mt-1`} value={f.symbol} onChange={set("symbol")} maxLength={30} placeholder="e.g. IBM" /></label>
        <label className="block text-xs text-muted">Name (optional)<input className={`${input} mt-1`} value={f.name} onChange={set("name")} maxLength={200} placeholder="IBM RSU" /></label>
        <label className="block text-xs text-muted">Currency
          <select className={`${input} mt-1`} value={f.currency} onChange={set("currency")}>
            {["USD", "EUR", "GBP", "CAD", "AUD", "CHF", "SGD", "JPY"].map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
        <label className="block text-xs text-muted">Grant name<input className={`${input} mt-1`} value={f.grant} onChange={set("grant")} maxLength={60} placeholder="e.g. 2025 grant" /></label>
        <label className="col-span-2 block text-xs text-muted md:col-span-4">
          Vests, one per line: date, units, tax-withheld units (optional), vest-day price (optional)
          <textarea className={`${input} mt-1 h-28 font-mono`} value={f.vests} onChange={set("vests")} placeholder={"2026-03-15, 25, 9\n2026-09-15, 25, 9, 152.30\n2027-03-15, 50"} />
        </label>
        <div className="col-span-2 flex items-center gap-3 md:col-span-4">
          <button className={btnPrimary} type="submit">Add vests</button>
          {msg && <span className="text-sm">{msg}</span>}
        </div>
      </form>
      <p className="mt-2 text-xs text-muted">Vests dated before today go into Holdings by themselves: units minus tax-withheld, costed at the price on vest day (your price if you give one, otherwise the market close) and that day's exchange rate. Future vests move over on their vest date. Using the same ticker and grant name again adds more vests. Edit or delete a vest above.</p>
    </Card>
  );
}
