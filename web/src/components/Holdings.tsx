import { Fragment, useEffect, useMemo, useState } from "react";
import { api, ASSET_LABELS, needsManualPrice, type AssetClass, type Holding } from "../api";
import { classColor } from "../assetStyle";
import { holdingView, useCurrency, type HoldingView } from "../currency";
import { buildRows, POOL_LABEL, type Row } from "../group";
import { fmtInr, fmtPct, fmtQty, gainClass } from "../format";
import { btn, Card, input } from "./ui";

type SortKey = "name" | "qty" | "avg" | "price" | "value" | "pnl" | "pct" | "xirr";
type Dir = "asc" | "desc";
interface Sort { key: SortKey; dir: Dir }

const STORAGE_KEY = "holdingsSort";
const KEYS: SortKey[] = ["name", "qty", "avg", "price", "value", "pnl", "pct", "xirr"];
const DEFAULT_SORT: Sort = { key: "value", dir: "desc" };

/** The last sort is remembered in the browser. Anything unexpected falls back to the default. */
function loadSort(): Sort {
  try {
    const s = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<Sort> | null;
    if (s && KEYS.includes(s.key as SortKey) && (s.dir === "asc" || s.dir === "desc")) return { key: s.key as SortKey, dir: s.dir };
  } catch { /* corrupt value: ignore */ }
  return DEFAULT_SORT;
}

const MOBILE_SORTS: { key: SortKey; label: string }[] = [
  { key: "value", label: "Value" }, { key: "pnl", label: "P&L" }, { key: "pct", label: "P&L %" }, { key: "name", label: "Name" },
];

/**
 * Sort value for a holding. Money columns always use the rupee figures, so a USD and a
 * rupee holding compare by what they are actually worth, whichever currency is displayed.
 */
function sortValue(h: Holding, key: SortKey, cur: ReturnType<typeof useCurrency>): number | string | null {
  switch (key) {
    case "name": return (h.name ?? h.symbol).toLowerCase();
    case "qty": return h.qty;
    case "avg": return h.avgCost;
    case "price": return h.price;
    case "value": return h.value;
    case "pnl": return h.unrealized;
    case "pct": return holdingView(h, cur).pct;
    case "xirr": return h.xirr;
  }
}

/** Empty values always sort last, in either direction. */
function compare(a: Row, b: Row, s: Sort, cur: ReturnType<typeof useCurrency>): number {
  const x = sortValue(a.h, s.key, cur);
  const y = sortValue(b.h, s.key, cur);
  if (x == null && y == null) return 0;
  if (x == null) return 1;
  if (y == null) return -1;
  const c = typeof x === "string" ? x.localeCompare(String(y)) : x - Number(y);
  return s.dir === "asc" ? c : -c;
}

/** Only for rupee holdings with no market feed (FD, PPF, gold...). Foreign prices are fetched. */
function PriceEditor({ h, onDone }: { h: Holding; onDone: () => void }) {
  const [v, setV] = useState("");
  const [err, setErr] = useState(false);
  return (
    <form
      className="flex gap-1"
      onSubmit={async (e) => {
        e.preventDefault();
        const n = Number(v);
        if (!(n > 0)) return setErr(true);
        try { await api.setPrice(h.instrumentId, n); setV(""); setErr(false); onDone(); } catch { setErr(true); }
      }}
    >
      <input className={`${input} w-28 ${err ? "border-loss" : ""}`} inputMode="decimal" placeholder="Price (₹)" value={v} onChange={(e) => setV(e.target.value)} aria-label={`Set price for ${h.name ?? h.symbol}`} />
      <button className={btn} type="submit">Set</button>
    </form>
  );
}

/** P&L bar sized against the largest move on screen. */
function PnlBar({ pct, max }: { pct: number | null; max: number }) {
  if (pct == null || max <= 0) return null;
  const w = Math.max(4, Math.min(100, (Math.abs(pct) / max) * 100));
  return (
    <div className="ml-auto mt-1 h-1 w-16 overflow-hidden rounded-full bg-line" aria-hidden>
      <div className={`h-full rounded-full ${pct >= 0 ? "bg-gain" : "bg-loss"}`} style={{ width: `${w}%` }} />
    </div>
  );
}

/** Under a USD value, the rupee equivalent the list is actually ordered by. */
function InrEquivalent({ h, v }: { h: Holding; v: HoldingView }) {
  if (v.cur === "INR" || h.value == null) return null;
  return <div className="text-[11px] font-normal text-muted">≈ {fmtInr(h.value)}</div>;
}

/** Tinted pill for a gain or loss figure. */
const tone = (n: number | null | undefined) =>
  n == null || n === 0 ? "text-muted" : n > 0 ? "bg-gain/10 text-gain" : "bg-loss/10 text-loss";

function PriceCell({ h, v, onChange }: { h: Holding; v: HoldingView; onChange: () => void }) {
  const manual = needsManualPrice(h);
  return (
    <div className="flex flex-col items-end gap-1">
      {v.price != null ? <span className="text-accent">{v.m.fmt2(v.price)}</span> : !manual && <span className="text-xs text-warn">No price yet</span>}
      {manual && <PriceEditor h={h} onDone={onChange} />}
    </div>
  );
}

/** Opens a holding's detail: the ESPP / RSU breakdown for a group, or just the purchases for a single one. */
function ExpandButton({ row, open, onToggle }: { row: Row; open: boolean; onToggle: () => void }) {
  if (!row.parts && !row.h.pool) return null;
  return (
    <button className="mt-1 inline-flex items-center gap-1 rounded-md border border-line px-2 py-0.5 text-xs font-medium text-accent hover:border-accent" aria-expanded={open} onClick={onToggle}>
      <span aria-hidden>{open ? "▾" : "▸"}</span>{open ? "Hide" : "Breakdown"}
    </button>
  );
}

/** One of the ESPP / RSU parts of a group: its own totals. Purchases and vests are managed on the company tab. */
function PartPanel({ part }: { part: Holding }) {
  const cur = useCurrency();
  const v = holdingView(part, cur);
  const m = v.m;
  const label = POOL_LABEL[part.pool ?? "MANUAL"];
  const color = part.pool === "RSU" ? "var(--color-accent)" : "var(--cls-foreign)";
  return (
    <div className="rounded-lg border border-line bg-surface p-3" style={{ borderLeft: `4px solid ${color}` }}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h4 className="text-sm font-semibold" style={{ color }}>{label}</h4>
        <div className="num flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <span><span className="text-muted">Qty </span>{fmtQty(part.qty)}</span>
          <span><span className="text-muted">Avg </span>{m.fmt2(v.avgCost)}</span>
          <span><span className="text-muted">Invested </span>{m.fmt(v.invested)}</span>
          <span><span className="text-muted">Value </span><b>{m.fmt(v.value)}</b></span>
          <span className={`rounded-md px-1.5 font-medium ${tone(v.unrealized)}`}>{m.fmt(v.unrealized)} ({fmtPct(v.pct)})</span>
          <span className={gainClass(part.xirr)}><span className="text-muted">XIRR </span>{fmtPct(part.xirr)}</span>
        </div>
      </div>
    </div>
  );
}

const COLUMNS: { key: SortKey; label: string; align: "left" | "right" }[] = [
  { key: "name", label: "Instrument", align: "left" },
  { key: "qty", label: "Qty", align: "right" },
  { key: "avg", label: "Avg cost", align: "right" },
  { key: "price", label: "Price", align: "right" },
  { key: "value", label: "Value", align: "right" },
  { key: "pnl", label: "P&L", align: "right" },
  { key: "pct", label: "P&L %", align: "right" },
  { key: "xirr", label: "XIRR", align: "right" },
];

export function Holdings({ holdings, onChange, onManage }: { holdings: Holding[]; onChange: () => void; onManage: () => void }) {
  const cur = useCurrency();
  const [sort, setSort] = useState<Sort>(loadSort);
  const [cls, setCls] = useState<AssetClass | "ALL">("ALL");
  const [editing, setEditing] = useState<string | null>(null); // row whose breakdown / purchases are open

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(sort)); } catch { /* storage unavailable: not remembered */ }
  }, [sort]);

  /** Same column flips direction; a new column starts descending (ascending for names). */
  const pick = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "name" ? "asc" : "desc" }));

  // ESPP and RSU shares of one ticker are shown as a single parent row. A part with no shares left
  // stays reachable inside the group, so its purchases can still be corrected.
  const all = useMemo(() => buildRows(holdings.filter((h) => h.qty > 1e-9 || h.pool)).filter((r) => r.h.qty > 1e-9 || r.parts), [holdings]);
  const counts = useMemo(() => {
    const m = new Map<AssetClass, number>();
    for (const r of all) m.set(r.h.assetClass, (m.get(r.h.assetClass) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [all]);

  // Recomputed whenever prices, the filter, the sort or the currency change, so the order stays live.
  const rows = useMemo(
    () => all.filter((r) => cls === "ALL" || r.h.assetClass === cls).sort((a, b) => compare(a, b, sort, cur)),
    [all, sort, cls, cur],
  );

  const maxPct = Math.max(0, ...rows.map((r) => Math.abs(holdingView(r.h, cur).pct ?? 0)));

  const chip = (active: boolean) =>
    `inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
      active ? "border-accent bg-accent text-white" : "border-line bg-surface text-muted hover:border-accent hover:text-ink"
    }`;

  return (
    <Card title={`Holdings (${rows.length})`}>
      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="group" aria-label="Filter by asset class">
          <button className={chip(cls === "ALL")} aria-pressed={cls === "ALL"} onClick={() => setCls("ALL")}>
            All <span className="opacity-70">{all.length}</span>
          </button>
          {counts.map(([c, n]) => (
            <button key={c} className={chip(cls === c)} aria-pressed={cls === c} onClick={() => setCls(c)}>
              <span className="h-2 w-2 rounded-full" style={{ background: cls === c ? "#fff" : classColor(c) }} />
              {ASSET_LABELS[c]} <span className="opacity-70">{n}</span>
            </button>
          ))}
        </div>
        {/* Phones have no table header, so they get a compact sort control. */}
        <div className="flex items-center gap-2 md:hidden">
          <select className={`${input} w-auto`} value={sort.key} onChange={(e) => setSort({ key: e.target.value as SortKey, dir: e.target.value === "name" ? "asc" : "desc" })} aria-label="Sort by">
            {MOBILE_SORTS.map((s) => <option key={s.key} value={s.key}>Sort: {s.label}</option>)}
          </select>
          <button className={btn} onClick={() => setSort({ ...sort, dir: sort.dir === "asc" ? "desc" : "asc" })} aria-label="Reverse sort order">
            {sort.dir === "asc" ? "Low to high" : "High to low"}
          </button>
        </div>
      </div>

      {rows.length === 0 && <p className="text-sm text-muted">Nothing to show.</p>}

      {/* Desktop table */}
      <div className="hidden overflow-x-auto md:block">
        <table className="num w-full text-sm">
          <thead className="text-xs">
            <tr>
              {COLUMNS.map((c, i) => {
                const active = sort.key === c.key;
                return (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
                    className={`font-medium ${i === 0 ? "py-2 pl-3 pr-3" : "px-3"} ${c.align === "right" ? "text-right" : "text-left"}`}
                  >
                    <button
                      onClick={() => pick(c.key)}
                      className={`inline-flex items-center gap-1 rounded px-1 py-1 hover:text-ink ${active ? "text-accent" : "text-muted"}`}
                    >
                      {c.label}
                      <span aria-hidden className={active ? "" : "opacity-30"}>{active ? (sort.dir === "asc" ? "▲" : "▼") : "↕"}</span>
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const h = r.h;
              const v = holdingView(h, cur);
              const m = v.m;
              const isOpen = editing === r.key;
              const toggle = () => setEditing(isOpen ? null : r.key);
              return (
                <Fragment key={r.key}>
                <tr className={`border-t border-line align-top hover:bg-accent/5 ${i % 2 === 1 ? "bg-canvas/70" : ""}`}>
                  <td className="border-l-4 py-3 pl-3 pr-3" style={{ borderLeftColor: classColor(h.assetClass) }}>
                    <div className="text-[15px] font-semibold">{h.name ?? h.symbol}</div>
                    {h.name && !r.parts && <div className="mt-0.5 text-xs font-medium" style={{ color: classColor(h.assetClass) }}>{h.symbol}</div>}
                    {h.warnings.map((w) => <div key={w} className="mt-1 max-w-sm text-xs text-warn">{w}</div>)}
                    <ExpandButton row={r} open={isOpen} onToggle={toggle} />
                  </td>
                  <td className="px-3 text-right text-muted">{fmtQty(h.qty)}</td>
                  <td className="px-3 text-right">{m.fmt2(v.avgCost)}</td>
                  <td className="px-3 text-right"><PriceCell h={h} v={v} onChange={onChange} /></td>
                  <td className="px-3 text-right text-[15px] font-semibold">{m.fmt(v.value)}<InrEquivalent h={h} v={v} /></td>
                  <td className="px-3 text-right">
                    <span className={`inline-block rounded-md px-2 py-0.5 font-medium ${tone(v.unrealized)}`}>{m.fmt(v.unrealized)}</span>
                  </td>
                  <td className="px-3 text-right">
                    <span className={`inline-block rounded-md px-2 py-0.5 font-medium ${tone(v.pct)}`}>{fmtPct(v.pct)}</span>
                    <PnlBar pct={v.pct} max={maxPct} />
                  </td>
                  <td className={`px-3 text-right ${gainClass(h.xirr)}`}>
                    {h.xirr != null ? fmtPct(h.xirr) : h.basis === "broker"
                      ? <span className="text-xs text-muted" title="Zerodha doesn't share purchase dates. Import your Console tradebook (Add / Import) to get XIRR.">Import trades</span>
                      : <span className="text-muted" title="XIRR needs at least 30 days of history">-</span>}
                  </td>
                </tr>
                {isOpen && (
                  <tr className="bg-canvas/70">
                    <td colSpan={COLUMNS.length} className="px-3 pb-4 pt-1">
                      <div className="space-y-3">
                        {(r.parts ?? [h]).map((part) => <PartPanel key={part.instrumentId} part={part} />)}
                      </div>
                      <button className="mt-2 text-xs font-medium text-accent hover:underline" onClick={onManage}>Manage purchases and vests →</button>
                    </td>
                  </tr>
                )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile cards */}
      <ul className="space-y-3 md:hidden">
        {rows.map((r, i) => {
          const h = r.h;
          const v = holdingView(h, cur);
          const m = v.m;
          const isOpen = editing === r.key;
          return (
            <li key={r.key} className={`num rounded-lg border border-line border-l-4 p-3 text-sm ${i % 2 === 1 ? "bg-canvas/70" : "bg-surface"}`} style={{ borderLeftColor: classColor(h.assetClass) }}>
              <div className="flex justify-between gap-3">
                <div className="min-w-0">
                  <div className="truncate text-[15px] font-semibold">{h.name ?? h.symbol}</div>
                  {h.name && !r.parts && <div className="mt-0.5 text-xs font-medium" style={{ color: classColor(h.assetClass) }}>{h.symbol}</div>}
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-[15px] font-semibold">{m.fmt(v.value)}<InrEquivalent h={h} v={v} /></div>
                  <div className="mt-1 flex justify-end gap-1.5 text-xs">
                    <span className={`rounded-md px-1.5 py-0.5 font-medium ${tone(v.unrealized)}`}>{m.fmt(v.unrealized)}</span>
                    <span className={`rounded-md px-1.5 py-0.5 font-medium ${tone(v.pct)}`}>{fmtPct(v.pct)}</span>
                  </div>
                  <PnlBar pct={v.pct} max={maxPct} />
                </div>
              </div>
              <div className="mt-2 text-xs text-muted">
                {fmtQty(h.qty)} units · Avg {m.fmt2(v.avgCost)} · Price {v.price != null ? m.fmt2(v.price) : "none yet"}
              </div>
              {needsManualPrice(h) && <div className="mt-2"><PriceEditor h={h} onDone={onChange} /></div>}
              <ExpandButton row={r} open={isOpen} onToggle={() => setEditing(isOpen ? null : r.key)} />
              {isOpen && (
                <div className="mt-2 space-y-3">
                  {(r.parts ?? [h]).map((part) => <PartPanel key={part.instrumentId} part={part} />)}
                  <button className="text-xs font-medium text-accent hover:underline" onClick={onManage}>Manage purchases and vests →</button>
                </div>
              )}
              {h.warnings.map((w) => <div key={w} className="mt-1 text-xs text-warn">{w}</div>)}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
