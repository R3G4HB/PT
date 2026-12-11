import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import { ASSET_LABELS, type Portfolio } from "../api";
import { isForeign, useCurrency } from "../currency";
import { fmtCompact, fmtInr, fmtPct, gainClass, money } from "../format";
import { Card } from "./ui";

// Edit this palette to restyle the allocation chart.
const PALETTE = ["#2563eb", "#0f9d58", "#f59e0b", "#8b5cf6", "#ec4899", "#14b8a6", "#ef4444", "#64748b", "#84cc16", "#06b6d4", "#a855f7"];

interface Seg { invested: number; value: number; unpriced: boolean; count: number }

/** Same four figures in the same order for every block, so blocks can be compared at a glance. */
function Summary({ title, subtitle, seg, fmt, share, accent, note }: {
  title: string; subtitle?: string; seg: Seg; fmt: (n: number) => string; share?: number; accent: string; note?: string;
}) {
  const pnl = seg.value - seg.invested;
  const pct = seg.invested > 0 ? pnl / seg.invested : null;
  return (
    <section className="rounded-xl border border-line bg-surface p-4 sm:p-5" style={{ borderTop: `3px solid ${accent}` }}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        <span className="text-xs text-muted">{subtitle}{share != null ? `${subtitle ? " · " : ""}${(share * 100).toFixed(0)}% of portfolio` : ""}</span>
      </div>
      <dl className="num mt-3 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <div><dt className="text-xs text-muted">Invested</dt><dd className="mt-0.5 text-lg font-semibold">{fmt(seg.invested)}</dd></div>
        <div><dt className="text-xs text-muted">Current value</dt><dd className="mt-0.5 text-lg font-semibold" style={{ color: accent }}>{fmt(seg.value)}</dd></div>
        <div><dt className="text-xs text-muted">P&L</dt><dd className={`mt-0.5 text-lg font-semibold ${gainClass(pnl)}`}>{fmt(pnl)}</dd></div>
        <div><dt className="text-xs text-muted">P&L %</dt><dd className={`mt-0.5 text-lg font-semibold ${gainClass(pnl)}`}>{fmtPct(pct)}</dd></div>
      </dl>
      {note && <p className="mt-3 text-xs text-muted">{note}</p>}
      {seg.unpriced && <p className="mt-2 text-xs text-warn">Some positions have no price yet and are counted at cost. Use Update prices.</p>}
    </section>
  );
}

export function Overview({ p }: { p: Portfolio }) {
  const cur = useCurrency();
  const t = p.totals;
  const alloc = p.allocation.map((a) => ({ ...a, shown: a.value }));

  const open = p.holdings.filter((h) => h.qty > 1e-9);
  const indian = open.filter((h) => !isForeign(h));
  const foreign = open.filter(isForeign);
  const seg = (hs: typeof open, usd: boolean): Seg => ({
    invested: hs.reduce((n, h) => n + (usd ? h.usd!.invested : h.invested), 0),
    value: hs.reduce((n, h) => n + (usd ? (h.usd!.value ?? h.usd!.invested) : (h.value ?? h.invested)), 0),
    unpriced: hs.some((h) => h.price == null && h.nativePrice == null),
    count: hs.length,
  });
  const useUsd = cur === "USD" && foreign.length > 0 && foreign.every((h) => h.usd);
  const foreignInr = seg(foreign, false);
  const foreignShown = useUsd ? seg(foreign, true) : foreignInr;
  const indianSeg = seg(indian, false);
  const total: Seg = { invested: t.invested, value: t.value, unpriced: indianSeg.unpriced || foreignInr.unpriced, count: open.length };
  const fm = money(useUsd ? "USD" : "INR");
  const share = (v: number) => (t.value > 0 ? v / t.value : 0);
  const fy = p.taxByFy[0];
  const warnCount = p.holdings.reduce((n, h) => n + h.warnings.length, 0);
  return (
    <div className="space-y-4">
      <Summary
        title="Total portfolio"
        subtitle={`INR · ${total.count} holdings`}
        seg={total}
        fmt={fmtInr}
        accent="var(--color-accent)"
        note={t.xirr != null ? `XIRR ${fmtPct(t.xirr)} across holdings with trade history.` : "XIRR needs holdings with dated trades. Import your Console tradebook."}
      />
      <div className={`grid gap-4 ${foreign.length > 0 ? "lg:grid-cols-2" : ""}`}>
        <Summary title="Indian holdings" subtitle={`INR · ${indianSeg.count}`} seg={indianSeg} fmt={fmtInr} share={share(indianSeg.value)} accent="var(--cls-equity)" />
        {foreign.length > 0 && (
          <Summary
            title="Foreign holdings"
            subtitle={`${useUsd ? "USD" : "INR"} · ${foreign.length}`}
            seg={foreignShown}
            fmt={fm.fmt}
            share={share(foreignInr.value)}
            accent="var(--cls-foreign)"
            note={useUsd ? `Worth ${fmtInr(foreignInr.value)} at today's rate. That is the amount counted in the totals.` : undefined}
          />
        )}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Allocation (INR)">
          {alloc.length === 0 ? (
            <p className="text-sm text-muted">No holdings yet. Import a tradebook or sync Zerodha.</p>
          ) : (
            <div className="flex flex-col items-center gap-4 sm:flex-row">
              <div className="h-48 w-48 shrink-0">
                <ResponsiveContainer>
                  <PieChart>
                    <Pie data={alloc} dataKey="shown" nameKey="assetClass" innerRadius="60%" stroke="none">
                      {alloc.map((a, i) => <Cell key={a.assetClass} fill={PALETTE[i % PALETTE.length]} />)}
                    </Pie>
                    <Tooltip formatter={(v) => fmtCompact(Number(v))} labelFormatter={(l) => ASSET_LABELS[l as keyof typeof ASSET_LABELS] ?? l} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <ul className="w-full space-y-1.5 text-sm">
                {alloc.map((a, i) => (
                  <li key={a.assetClass} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: PALETTE[i % PALETTE.length] }} />
                      {ASSET_LABELS[a.assetClass]}
                    </span>
                    <span className="num text-muted">{(a.pct * 100).toFixed(1)}% · {fmtCompact(a.shown)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
        <Card title={fy ? `Tax snapshot (INR), FY ${fy.fy}` : "Tax snapshot (INR)"}>
          {fy ? (
            <dl className="num grid grid-cols-2 gap-y-2 text-sm">
              <dt className="text-muted">Short-term gains</dt><dd className={`text-right ${gainClass(fy.stcg)}`}>{fmtInr(fy.stcg)}</dd>
              <dt className="text-muted">Long-term gains</dt><dd className={`text-right ${gainClass(fy.ltcg)}`}>{fmtInr(fy.ltcg)}</dd>
              <dt className="text-muted">Est. equity tax</dt><dd className="text-right font-medium">{fmtInr(fy.estimatedEquityTax)}</dd>
              <dt className="text-muted">Dividends (all time)</dt><dd className="text-right">{fmtInr(t.dividends)}</dd>
            </dl>
          ) : (
            <p className="text-sm text-muted">No realised gains yet.</p>
          )}
          <p className="mt-3 text-xs text-muted">Estimate only. Excludes surcharge, cess and carried-forward losses. Not tax advice.</p>
        </Card>
      </div>
      {warnCount > 0 && (
        <p className="rounded-lg border border-line bg-surface px-4 py-2 text-sm text-warn">
          {warnCount} data warning{warnCount > 1 ? "s" : ""}. See the Holdings tab.
        </p>
      )}
    </div>
  );
}
