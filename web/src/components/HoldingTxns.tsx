import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, type Holding, type HoldingTxn } from "../api";
import { parseBulk } from "../bulkParse";
import { fmtQty, money } from "../format";
import { btn, btnPrimary, input } from "./ui";

const today = () => new Date().toISOString().slice(0, 10);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function Row({ t, cur, onChange, striped }: { t: HoldingTxn; cur: string; onChange: () => void; striped: boolean }) {
  const m = money(cur === "USD" ? "USD" : "INR");
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState({ date: t.date, qty: String(t.qty), price: String(t.price), charges: String(t.charges), fx: "" });
  const [err, setErr] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const reset = () => { setF({ date: t.date, qty: String(t.qty), price: String(t.price), charges: String(t.charges), fx: "" }); setErr(false); setEditing(false); };

  const save = async () => {
    const qty = Number(f.qty), price = Number(f.price), charges = Number(f.charges || 0);
    const fx = f.fx.trim() === "" ? undefined : Number(f.fx);
    if (!DATE.test(f.date) || !(qty > 0) || !(price >= 0) || !(charges >= 0) || (fx !== undefined && !(fx > 0))) return setErr(true);
    try { await api.updateTxn(t.id, { date: f.date, qty, price, charges, ...(fx ? { fx } : {}) }); setEditing(false); setErr(false); onChange(); }
    catch { setErr(true); }
  };
  const remove = async () => {
    if (!window.confirm(`Delete the ${t.side.toLowerCase()} of ${fmtQty(t.qty)} on ${t.date}?`)) return;
    try { await api.deleteTxn(t.id); onChange(); } catch { setErr(true); }
  };
  const cls = `${input} text-right ${err ? "border-loss" : ""}`;

  return (
    <tr className={`border-t border-line ${striped ? "bg-surface/70" : ""}`}>
      <td className="py-2 pl-2 pr-3">{editing ? <input className={`${input} w-36`} type="date" value={f.date} max={today()} onChange={set("date")} aria-label="Date" /> : t.date}</td>
      <td className="px-3"><span className={t.side === "SELL" ? "text-loss" : "text-gain"}>{t.side === "SELL" ? "Sell" : "Buy"}</span></td>
      <td className="px-3 text-right">{editing ? <input className={`${cls} w-24`} inputMode="decimal" value={f.qty} onChange={set("qty")} aria-label="Units" /> : fmtQty(t.qty)}</td>
      <td className="px-3 text-right">{editing ? <input className={`${cls} w-24`} inputMode="decimal" value={f.price} onChange={set("price")} aria-label="Price per unit" /> : m.fmt2(t.price)}</td>
      <td className="px-3 text-right">
        {editing ? <input className={`${cls} w-24`} inputMode="decimal" value={f.fx} onChange={set("fx")} placeholder={t.fx ? t.fx.toFixed(2) : "market"} aria-label="Rupees per unit" /> : t.fx ? t.fx.toFixed(2) : "-"}
      </td>
      <td className="pl-3 text-right">
        {!t.editable ? (
          <span className="text-xs text-muted">{t.source === "rsu" ? "Edit under RSU vests" : "Imported"}</span>
        ) : editing ? (
          <span className="inline-flex gap-1"><button className={btnPrimary} onClick={() => void save()}>Save</button><button className={btn} onClick={reset}>Cancel</button></span>
        ) : (
          <span className="inline-flex gap-1"><button className={btn} onClick={() => setEditing(true)}>Edit</button><button className={`${btn} text-loss`} onClick={() => void remove()}>Delete</button></span>
        )}
      </td>
    </tr>
  );
}

/** Purchases and sales of one hand-entered foreign holding (ESPP, RSU shares): edit, delete or add. */
export function HoldingTxns({ h, onChange }: { h: Holding; onChange: () => void }) {
  const [rows, setRows] = useState<HoldingTxn[] | null>(null);
  const [error, setError] = useState(false);
  const [f, setF] = useState({ side: "BUY", date: today(), qty: "", price: "", fx: "" });
  const [msg, setMsg] = useState("");
  const [bulk, setBulk] = useState(false);
  const [paste, setPaste] = useState("");
  const [bulkMsg, setBulkMsg] = useState("");
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const sym = h.currency === "USD" ? "$" : h.currency;

  const load = useCallback(() => {
    api.holdingTxns(h.instrumentId).then((d) => { setRows(d.rows); setError(false); }).catch(() => setError(true));
  }, [h.instrumentId]);
  useEffect(load, [load]);
  const changed = () => { load(); onChange(); };

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const qty = Number(f.qty), price = Number(f.price), fx = f.fx.trim() === "" ? undefined : Number(f.fx);
    if (!DATE.test(f.date) || !(qty > 0) || !(price >= 0) || f.price.trim() === "" || (fx !== undefined && !(fx > 0))) return setMsg("Check the fields.");
    try {
      await api.addTxn({
        symbol: h.symbol, assetClass: "FOREIGN_EQUITY", side: f.side, date: f.date, qty, price, currency: h.currency,
        pool: h.pool ?? "MANUAL", ...(fx ? { fx } : {}),
      });
      setMsg("Saved."); setF({ ...f, qty: "", price: "", fx: "" }); changed();
    } catch { setMsg("Could not save. If the exchange rate can't be fetched, enter it."); }
  };

  const addBulk = async (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseBulk(paste);
    if ("error" in parsed) return setBulkMsg(parsed.error);
    try {
      const r = await api.addTxnBulk({ symbol: h.symbol, currency: h.currency, pool: h.pool ?? "MANUAL", entries: parsed.entries });
      setBulkMsg(`Added ${r.added}${r.duplicates ? `, ${r.duplicates} already there` : ""}.`);
      if (r.added > 0) { setPaste(""); changed(); }
    } catch { setBulkMsg("Could not save. Nothing was added. If rates can't be fetched, add a rate to each line."); }
  };

  return (
    <div className="rounded-lg border border-line bg-canvas/50 p-3">
      <h4 className="mb-2 text-sm font-semibold">Purchases and sales</h4>
      {error && <p className="text-sm text-loss">Could not load.</p>}
      {rows && (
        <div className="max-h-96 overflow-auto">
          <table className="num w-full text-sm">
            <thead className="text-left text-xs text-muted">
              <tr><th className="py-1 pr-3 font-medium">Date</th><th className="px-3 font-medium">Type</th><th className="px-3 text-right font-medium">Units</th><th className="px-3 text-right font-medium">Price ({sym})</th><th className="px-3 text-right font-medium">₹ per {h.currency}</th><th /></tr>
            </thead>
            <tbody>{rows.map((t, i) => <Row key={t.id} t={t} cur={h.currency} onChange={changed} striped={i % 2 === 1} />)}</tbody>
          </table>
        </div>
      )}
      <form onSubmit={add} className="mt-3 flex flex-wrap items-end gap-2">
        <label className="text-xs text-muted">Type
          <select className={`${input} mt-1`} value={f.side} onChange={set("side")}><option value="BUY">Buy</option><option value="SELL">Sell</option></select>
        </label>
        <label className="text-xs text-muted">Date<input className={`${input} mt-1 w-36`} type="date" value={f.date} max={today()} onChange={set("date")} /></label>
        <label className="text-xs text-muted">Units<input className={`${input} mt-1 w-24`} inputMode="decimal" value={f.qty} onChange={set("qty")} /></label>
        <label className="text-xs text-muted">Price ({sym})<input className={`${input} mt-1 w-28`} inputMode="decimal" value={f.price} onChange={set("price")} /></label>
        <label className="text-xs text-muted">₹ per {h.currency} (optional)<input className={`${input} mt-1 w-32`} inputMode="decimal" value={f.fx} onChange={set("fx")} placeholder="market rate" /></label>
        <button className={btnPrimary} type="submit">Add</button>
        {msg && <span className="text-sm">{msg}</span>}
      </form>
      <div className="mt-3">
        <button type="button" className={btn} aria-expanded={bulk} onClick={() => setBulk(!bulk)}>{bulk ? "Hide monthly entry" : "Add several months at once"}</button>
        {bulk && (
          <form onSubmit={addBulk} className="mt-2">
            <textarea
              className={`${input} h-32 font-mono`}
              value={paste}
              onChange={(e) => setPaste(e.target.value)}
              aria-label="Purchases, one per line"
              placeholder={"2026-01, 0.855, 258.20\n2026-02, 1.136, 201.79\n2026-03, 1.08, 203.68"}
            />
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <button className={btnPrimary} type="submit">Add all</button>
              {bulkMsg && <span className="text-sm">{bulkMsg}</span>}
            </div>
            <p className="mt-1 text-xs text-muted">One purchase per line: month or date, units, price ({sym}). A month is dated its last day. You can paste straight from a spreadsheet. Each line gets that day's market exchange rate; add a fourth number to use your own. Pasting the same lines again does not double them.</p>
          </form>
        )}
      </div>
      <p className="mt-2 text-xs text-muted">The price updates by itself. Use this to correct a purchase, or add the next ESPP purchase or a sale. Changing a date without an exchange rate fetches that day's market rate.</p>
    </div>
  );
}
