import { useEffect, useState, type FormEvent } from "react";
import { api, ASSET_LABELS, type AssetClass, type Holding, type ImportResult, type KiteStatus } from "../api";
import { btn, btnPrimary, Card, input } from "./ui";

const MAX_CSV_BYTES = 10 * 1024 * 1024;

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block text-xs text-muted">
      {label}
      <div className="mt-1 text-ink">{children}</div>
    </label>
  );
}

function ZerodhaCard({ onChange }: { onChange: () => void }) {
  const [s, setS] = useState<KiteStatus | null>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = () => api.kiteStatus().then(setS).catch(() => setS(null));
  useEffect(() => { void refresh(); }, []);

  const act = async (fn: () => Promise<string | void>) => {
    setBusy(true); setMsg("");
    try { const m = await fn(); if (m) setMsg(m); await refresh(); onChange(); }
    catch (e) { setMsg((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <Card title="Zerodha (Kite Connect)">
      {!s ? <p className="text-sm text-muted">Checking...</p> : !s.configured ? (
        <p className="text-sm text-muted">Set KITE_API_KEY and KITE_API_SECRET in .env, then restart the server. See the README.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {!s.connected ? (
            <button className={btnPrimary} disabled={busy} onClick={() => act(async () => { const { url } = await api.kiteLogin(); window.location.assign(url); })}>
              Log in to Zerodha
            </button>
          ) : (
            <>
              <button className={btnPrimary} disabled={busy} onClick={() => act(async () => `Synced ${(await api.kiteSync()).holdings} holdings`)}>Sync holdings and prices</button>
              <button className={btn} disabled={busy} onClick={() => act(() => api.kiteLogout())}>Disconnect</button>
            </>
          )}
          <span className="text-xs text-muted">{s.connected ? "Connected (session lasts until ~6 AM)" : "Login is needed once a day"}</span>
        </div>
      )}
      {msg && <p className="mt-2 text-sm">{msg}</p>}
    </Card>
  );
}

function CsvCard({ title, help, upload, onChange }: {
  title: string; help: string; upload: (content: string) => Promise<ImportResult>; onChange: () => void;
}) {
  const [res, setRes] = useState<ImportResult | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setErr(""); setRes(null);
    if (file.size > MAX_CSV_BYTES) return setErr("File is larger than 10 MB");
    setBusy(true);
    try { setRes(await upload(await file.text())); onChange(); }
    catch { setErr("Import failed and nothing was saved. Check that this is the right CSV, and that you are online."); }
    finally { setBusy(false); }
  };

  return (
    <Card title={title}>
      <p className="mb-3 text-sm text-muted">{help}</p>
      <input type="file" accept=".csv,text/csv" disabled={busy} onChange={(e) => void onFile(e.target.files?.[0])} className="text-sm" />
      {err && <p className="mt-2 text-sm text-loss">{err}</p>}
      {res && (
        <div className="mt-3 text-sm">
          <p>
            {res.added} added, {res.duplicates} duplicates skipped
            {res.skipped ? `, ${res.skipped} non-stock rows ignored` : ""}
            {res.errorCount > 0 && `, ${res.errorCount} rows rejected`}.
          </p>
          {res.errors.length > 0 && <ul className="mt-1 max-h-32 list-disc overflow-auto pl-5 text-xs text-warn">{res.errors.map((e) => <li key={e}>{e}</li>)}</ul>}
        </div>
      )}
    </Card>
  );
}

const today = () => new Date().toISOString().slice(0, 10);

function ManualCard({ onChange }: { onChange: () => void }) {
  const [f, setF] = useState({ symbol: "", assetClass: "GOLD" as AssetClass, side: "BUY", date: today(), qty: "", price: "", charges: "", currency: "USD", fx: "", pool: "MANUAL" });
  const [msg, setMsg] = useState("");
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const foreign = f.assetClass === "FOREIGN_EQUITY";
  const sym = foreign ? (f.currency === "USD" ? "$" : f.currency) : "₹";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const qty = Number(f.qty), price = Number(f.price), charges = Number(f.charges || 0);
    const fx = f.fx.trim() === "" ? undefined : Number(f.fx);
    if (!f.symbol.trim() || !(qty > 0) || !(price >= 0) || !(charges >= 0) || (fx !== undefined && !(fx > 0))) return setMsg("Check the fields.");
    const body: Record<string, unknown> = { symbol: f.symbol.trim(), assetClass: f.assetClass, side: f.side, date: f.date, qty, price, charges };
    if (foreign) { body.currency = f.currency; body.pool = f.pool; if (fx !== undefined) body.fx = fx; }
    try {
      await api.addTxn(body);
      setMsg("Saved."); setF({ ...f, symbol: "", qty: "", price: "", charges: "", fx: "" }); onChange();
    } catch { setMsg("Could not save. For a foreign stock, enter the exchange rate if the market rate can't be fetched."); }
  };

  return (
    <Card title="Add a transaction (any asset)">
      <form onSubmit={submit} className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Field label="Name / symbol"><input className={input} value={f.symbol} onChange={set("symbol")} maxLength={100} placeholder={foreign ? "Ticker, e.g. IBM" : "e.g. SGBJUN31"} /></Field>
        <Field label="Asset class">
          <select className={input} value={f.assetClass} onChange={set("assetClass")}>
            {(Object.keys(ASSET_LABELS) as AssetClass[]).map((c) => <option key={c} value={c}>{ASSET_LABELS[c]}</option>)}
          </select>
        </Field>
        <Field label="Type">
          <select className={input} value={f.side} onChange={set("side")}>
            <option value="BUY">Buy / invest</option><option value="SELL">Sell / redeem</option><option value="DIVIDEND">Dividend / interest</option>
          </select>
        </Field>
        <Field label="Date"><input className={input} type="date" value={f.date} max={today()} onChange={set("date")} /></Field>
        <Field label="Units"><input className={input} inputMode="decimal" value={f.qty} onChange={set("qty")} placeholder="1 for lump-sum" /></Field>
        <Field label={`Price per unit (${sym})`}><input className={input} inputMode="decimal" value={f.price} onChange={set("price")} /></Field>
        <Field label={`Charges (${sym})`}><input className={input} inputMode="decimal" value={f.charges} onChange={set("charges")} placeholder="0" /></Field>
        {foreign && (
          <>
            <Field label="Currency">
              <select className={input} value={f.currency} onChange={set("currency")}>
                {["USD", "EUR", "GBP", "CAD", "AUD", "CHF", "SGD", "JPY"].map((c) => <option key={c}>{c}</option>)}
              </select>
            </Field>
            <Field label="Which holding">
              <select className={input} value={f.pool} onChange={set("pool")}>
                <option value="MANUAL">ESPP / other shares</option><option value="RSU">RSU shares</option>
              </select>
            </Field>
            <Field label="₹ per unit you paid (optional)"><input className={input} inputMode="decimal" value={f.fx} onChange={set("fx")} placeholder="blank = market rate that day" /></Field>
          </>
        )}
        <div className="flex items-end"><button className={btnPrimary} type="submit">Save</button></div>
      </form>
      {foreign && <p className="mt-2 text-xs text-muted">For ESPP or RSU shares, use the ticker (e.g. IBM) so the price updates by itself. Prices and cost are kept in {f.currency}. Add each new purchase as another Buy. To sell RSU shares, choose Sell and "RSU shares".</p>}
      <p className="mt-2 text-xs text-muted">For an FD, PPF or EPF balance use 1 unit at the invested amount, then set the current value as the price in Holdings.</p>
      {msg && <p className="mt-2 text-sm">{msg}</p>}
    </Card>
  );
}

function SplitCard({ holdings, onChange }: { holdings: Holding[]; onChange: () => void }) {
  const [id, setId] = useState("");
  const [date, setDate] = useState(today());
  const [factor, setFactor] = useState("");
  const [msg, setMsg] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = Number(factor);
    if (!id || !(n > 0)) return setMsg("Pick an instrument and a factor.");
    try {
      await api.addAction({ instrumentId: Number(id), date, factor: n });
      setMsg("Saved."); setFactor(""); onChange();
    } catch { setMsg("Could not save."); }
  };
  return (
    <Card title="Split / bonus adjustment">
      <form onSubmit={submit} className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Field label="Instrument">
          <select className={input} value={id} onChange={(e) => setId(e.target.value)}>
            <option value="">Select</option>
            {holdings.map((h) => <option key={h.instrumentId} value={h.instrumentId}>{h.name ?? h.symbol}</option>)}
          </select>
        </Field>
        <Field label="Ex-date"><input className={input} type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Units multiplier"><input className={input} inputMode="decimal" value={factor} onChange={(e) => setFactor(e.target.value)} placeholder="1:5 split = 5, 1:1 bonus = 2" /></Field>
        <div className="flex items-end"><button className={btn} type="submit">Add</button></div>
      </form>
      {msg && <p className="mt-2 text-sm">{msg}</p>}
    </Card>
  );
}

function NavCard({ onChange }: { onChange: () => void }) {
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Card title="Mutual fund NAVs (AMFI)">
      <button className={btn} disabled={busy} onClick={async () => {
        setBusy(true);
        try { setMsg(`Updated ${(await api.syncAmfi()).updated} funds`); onChange(); } catch { setMsg("Could not fetch NAVs."); } finally { setBusy(false); }
      }}>Refresh NAVs</button>
      <p className="mt-2 text-xs text-muted">Matches funds by ISIN. Funds imported without an ISIN need a manual price.</p>
      {msg && <p className="mt-2 text-sm">{msg}</p>}
    </Card>
  );
}

export function AddImport({ holdings, onChange }: { holdings: Holding[]; onChange: () => void }) {
  return (
    <div className="grid gap-4">
      <ZerodhaCard onChange={onChange} />
      <CsvCard
        title="Import Zerodha tradebook CSV"
        help="Download the Tradebook from Zerodha Console (Reports, Tradebook), per financial year, and upload it here. Re-uploading is safe: duplicates are skipped. Mutual fund files work if they have date, scheme, type, units and NAV columns."
        upload={api.importCsv}
        onChange={onChange}
      />
      <CsvCard
        title="Import Interactive Brokers (IBKR) trades"
        help="In IBKR, create a Flex Query of type Trades with fields Symbol, ISIN, Description, Asset Class, Currency, Trade Date, Buy/Sell, Quantity, Trade Price, IB Commission and Trade ID. Run it as CSV and upload it here. An Activity Statement CSV that includes the Trades section also works. Stocks and ETFs only. Prices are converted to INR at the exchange rate on each trade date, and the import is cancelled if rates can't be fetched. Then use Refresh foreign prices (Overview or Holdings) to fetch current prices."
        upload={api.importIbkr}
        onChange={onChange}
      />
      <NavCard onChange={onChange} />
      <ManualCard onChange={onChange} />
      <SplitCard holdings={holdings} onChange={onChange} />
    </div>
  );
}
