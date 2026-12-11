import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { api, type Portfolio, type RsuSummary } from "./api";
import { AddImport } from "./components/AddImport";
import { Holdings } from "./components/Holdings";
import { PriceSync } from "./components/PriceSync";
import { Realized } from "./components/Realized";
import { Companies, companySymbols } from "./components/Company";
import { btn } from "./components/ui";
import { CurrencyContext, isForeign, loadCurrency, saveCurrency, type Currency } from "./currency";
import { supabase } from "./auth";
import { Login } from "./components/Login";

const Overview = lazy(() => import("./components/Overview").then((m) => ({ default: m.Overview })));

const TABS = ["Overview", "Holdings", "Company", "Realised & Tax", "Add / Import"] as const;
type Tab = (typeof TABS)[number];

export function App() {
  const [session, setSession] = useState<import("@supabase/supabase-js").Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  useEffect(() => {
    if (!supabase) { setAuthReady(true); return; }
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setAuthReady(true); });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, next) => setSession(next));
    return () => subscription.unsubscribe();
  }, []);
  if (!authReady) return <div className="p-8 text-center text-sm text-muted">Loading secure session…</div>;
  if (!session) return <Login />;
  return <TrackerApp onSignOut={() => supabase?.auth.signOut()} />;
}

function TrackerApp({ onSignOut }: { onSignOut: () => void }) {
  const [tab, setTab] = useState<Tab>("Overview");
  const [p, setP] = useState<Portfolio | null>(null);
  const [error, setError] = useState(false);
  const [tick, setTick] = useState(0); // bumps on every reload so the company tab refetches
  const [rsu, setRsu] = useState<RsuSummary | null>(null);
  const [want, setWant] = useState<Currency>(loadCurrency);
  const [dark, setDark] = useState(document.documentElement.classList.contains("dark"));

  const load = useCallback(() => {
    api.portfolio().then((d) => { setP(d); setError(false); setTick((n) => n + 1); }).catch(() => setError(true));
  }, []);
  useEffect(load, [load]);
  useEffect(() => { api.rsu().then(setRsu).catch(() => undefined); }, [tick]);

  // The tab is named after the company, e.g. "IBM". With several companies it is "ESPP & RSU".
  const symbols = p ? companySymbols(p.holdings, rsu) : [];
  const label = (t: Tab) => (t === "Company" ? (symbols.length === 1 ? symbols[0]! : "ESPP & RSU") : t);

  const cur = want;
  const hasForeign = !!p?.holdings.some((h) => isForeign(h) && h.qty > 1e-9);
  const pick = (c: Currency) => { setWant(c); saveCurrency(c); };

  const toggleTheme = () => {
    const next = !dark;
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("theme", next ? "dark" : "light");
    setDark(next);
  };

  return (
    <div className="mx-auto max-w-6xl px-3 pb-12 sm:px-6">
      <header className="flex items-center justify-between gap-3 py-4">
        <div>
          <h1 className="text-lg font-semibold">Portfolio Tracker</h1>
          <p className="text-xs text-muted">{p ? `As of ${p.asOf}` : "Private portfolio"}</p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <PriceSync onUpdated={load} />
          {hasForeign && <span className="hidden text-xs text-muted sm:inline">Foreign holdings in</span>}
          <div className={`${hasForeign ? "inline-flex" : "hidden"} overflow-hidden rounded-lg border border-line text-sm`} role="group" aria-label="Currency for foreign holdings">
            {(["USD", "INR"] as const).map((c) => (
              <button
                key={c}
                aria-pressed={cur === c}
                onClick={() => pick(c)}
                className={`px-3 py-1.5 font-medium ${cur === c ? "bg-accent text-white" : "bg-surface text-muted hover:text-ink"}`}
              >
                {c}
              </button>
            ))}
          </div>
          <button className={btn} onClick={toggleTheme} aria-label="Toggle dark mode">{dark ? "Light" : "Dark"}</button>
          <button className={btn} onClick={() => api.backup().catch(() => setError(true))}>Backup</button>
          <button className={btn} onClick={onSignOut}>Sign out</button>
        </div>
      </header>
      {hasForeign && p && (
        <p className={`mb-3 text-xs ${p.usdInr ? "text-muted" : "text-warn"}`}>
          {p.usdInr
            ? `Rupee holdings stay in INR. Foreign holdings are valued in INR at 1 USD = ₹${p.usdInr.rate.toFixed(2)} (${p.usdInr.date}).`
            : "Live USD rate unavailable (offline?). INR values of foreign holdings use the rate from your last trade."}
        </p>
      )}
      <nav className="mb-4 flex gap-1 overflow-x-auto border-b border-line" role="tablist">
        {TABS.map((t) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onClick={() => setTab(t)}
            className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium ${tab === t ? "border-accent text-accent" : "border-transparent text-muted hover:text-ink"}`}
          >
            {label(t)}
          </button>
        ))}
      </nav>
      {error && <p className="mb-4 rounded-lg border border-line bg-surface px-4 py-2 text-sm text-loss">Cannot reach the portfolio API. Check the backend deployment.</p>}
      {!p ? <p className="text-sm text-muted">Loading...</p> : (
        <CurrencyContext.Provider value={cur}>
          {tab === "Overview" && (
            <Suspense fallback={<p className="text-sm text-muted">Loading...</p>}>
              <Overview p={p} />
            </Suspense>
          )}
          {tab === "Holdings" && <Holdings holdings={p.holdings} onChange={load} onManage={() => setTab("Company")} />}
          {tab === "Company" && <Companies holdings={p.holdings} refreshKey={tick} onChange={load} />}
          {tab === "Realised & Tax" && <Realized p={p} />}
          {tab === "Add / Import" && <AddImport holdings={p.holdings} onChange={load} />}
        </CurrencyContext.Provider>
      )}
      <footer className="mt-10 border-t border-line pt-3 text-center text-xs text-muted">Portfolio Tracker v{__APP_VERSION__}</footer>
    </div>
  );
}
