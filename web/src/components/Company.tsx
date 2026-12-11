import { useCallback, useEffect, useMemo, useState } from "react";
import { api, type Holding, type RsuSummary } from "../api";
import { holdingView, useCurrency } from "../currency";
import { buildRows } from "../group";
import { fmtPct, fmtQty, gainClass } from "../format";
import { AddForm, Position } from "./Rsu";
import { HoldingTxns } from "./HoldingTxns";
import { Card } from "./ui";

/** Symbols that have ESPP shares, RSU shares or an RSU grant, one entry per (currency, ticker). */
export function companySymbols(holdings: Holding[], rsu: RsuSummary | null): string[] {
  const set = new Set<string>();
  for (const h of holdings) if (h.pool) set.add(h.symbol);
  for (const p of rsu?.positions ?? []) set.add(p.symbol);
  return [...set].sort();
}

function Figures({ h }: { h: Holding }) {
  const cur = useCurrency();
  const v = holdingView(h, cur);
  const m = v.m;
  return (
    <dl className="num grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-5">
      <div><dt className="text-xs text-muted">Units</dt><dd className="font-semibold">{fmtQty(h.qty)}</dd></div>
      <div><dt className="text-xs text-muted">Invested</dt><dd className="font-semibold">{m.fmt(v.invested)}</dd></div>
      <div><dt className="text-xs text-muted">Current value</dt><dd className="font-semibold">{m.fmt(v.value)}</dd></div>
      <div><dt className="text-xs text-muted">P&L</dt><dd className={`font-semibold ${gainClass(v.unrealized)}`}>{m.fmt(v.unrealized)} ({fmtPct(v.pct)})</dd></div>
      <div><dt className="text-xs text-muted">XIRR</dt><dd className={`font-semibold ${gainClass(h.xirr)}`}>{fmtPct(h.xirr)}</dd></div>
    </dl>
  );
}

function Company({ symbol, holdings, rsu, reloadRsu, onChange }: {
  symbol: string; holdings: Holding[]; rsu: RsuSummary | null; reloadRsu: () => void; onChange: () => void;
}) {
  const mine = holdings.filter((h) => h.pool && h.symbol === symbol);
  const espp = mine.filter((h) => h.pool === "MANUAL");
  const position = rsu?.positions.find((p) => p.symbol === symbol);
  const parent = useMemo(() => buildRows(mine)[0]?.h, [mine]);
  const both = () => { onChange(); reloadRsu(); };

  return (
    <div className="space-y-4">
      <Card title={`${symbol}: ESPP and RSU together`}>
        {parent && parent.qty > 0 ? <Figures h={parent} /> : <p className="text-sm text-muted">No shares held yet.</p>}
      </Card>

      <Card title="ESPP purchases">
        {espp.length === 0 ? (
          <p className="text-sm text-muted">No ESPP purchases yet. Add them in Add / Import, under Foreign stocks.</p>
        ) : (
          espp.map((h) => (
            <div key={h.instrumentId} className="space-y-3">
              <Figures h={h} />
              <HoldingTxns h={h} onChange={both} />
            </div>
          ))
        )}
      </Card>

      <div>
        <h3 className="mb-2 text-sm font-semibold text-muted">RSU grants and vests</h3>
        {position ? <Position p={position} onChange={both} /> : <Card><p className="text-sm text-muted">No RSUs for {symbol} yet. Add a grant below.</p></Card>}
      </div>
    </div>
  );
}

export function Companies({ holdings, refreshKey, onChange }: { holdings: Holding[]; refreshKey: number; onChange: () => void }) {
  const [rsu, setRsu] = useState<RsuSummary | null>(null);
  const [error, setError] = useState(false);
  const load = useCallback(() => { api.rsu().then((d) => { setRsu(d); setError(false); }).catch(() => setError(true)); }, []);
  useEffect(load, [load, refreshKey]);

  const symbols = useMemo(() => companySymbols(holdings, rsu), [holdings, rsu]);
  const [pick, setPick] = useState<string | null>(null);
  const active = pick && symbols.includes(pick) ? pick : symbols[0] ?? null;

  return (
    <div className="space-y-4">
      {error && <p className="rounded-lg border border-line bg-surface px-4 py-2 text-sm text-loss">Could not load RSUs.</p>}
      {symbols.length > 1 && (
        <div className="flex gap-2" role="group" aria-label="Company">
          {symbols.map((s) => (
            <button key={s} aria-pressed={active === s} onClick={() => setPick(s)}
              className={`rounded-full border px-3 py-1 text-xs font-medium ${active === s ? "border-accent bg-accent text-white" : "border-line bg-surface text-muted hover:text-ink"}`}>{s}</button>
          ))}
        </div>
      )}
      {active ? (
        <Company symbol={active} holdings={holdings} rsu={rsu} reloadRsu={load} onChange={onChange} />
      ) : (
        <Card><p className="text-sm text-muted">No ESPP or RSU shares yet. Add an RSU grant below, or ESPP purchases in Add / Import.</p></Card>
      )}
      <AddForm onChange={() => { load(); onChange(); }} />
    </div>
  );
}
