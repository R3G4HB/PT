import { useState } from "react";
import type { Portfolio } from "../api";
import { fmtInr, gainClass } from "../format";
import { btn, Card } from "./ui";

export function Realized({ p }: { p: Portfolio }) {
  const [fy, setFy] = useState("ALL");
  const rows = p.realized.filter((r) => fy === "ALL" || r.fy === fy);
  const fys = p.taxByFy.map((t) => t.fy);
  const exportHref = `/api/export/realized.csv${fy === "ALL" ? "" : `?fy=${fy}`}`;

  return (
    <div className="space-y-4">
      <Card title="Financial-year summary (INR)">
        {p.taxByFy.length === 0 ? (
          <p className="text-sm text-muted">No sales recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="num w-full text-sm">
              <thead className="text-left text-xs text-muted">
                <tr>
                  <th className="py-2 pr-3 font-medium">FY</th>
                  <th className="px-3 text-right font-medium">STCG</th>
                  <th className="px-3 text-right font-medium">LTCG</th>
                  <th className="px-3 text-right font-medium">LTCG exempt used</th>
                  <th className="pl-3 text-right font-medium">Est. equity tax</th>
                </tr>
              </thead>
              <tbody>
                {p.taxByFy.map((t) => (
                  <tr key={t.fy} className="border-t border-line">
                    <td className="py-2 pr-3 font-medium">{t.fy}</td>
                    <td className={`px-3 text-right ${gainClass(t.stcg)}`}>{fmtInr(t.stcg)}</td>
                    <td className={`px-3 text-right ${gainClass(t.ltcg)}`}>{fmtInr(t.ltcg)}</td>
                    <td className="px-3 text-right">{fmtInr(t.ltcgExemptionUsed)}</td>
                    <td className="pl-3 text-right">{fmtInr(t.estimatedEquityTax)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-xs text-muted">
          FIFO matching with charges included. Equity rates are hard-coded in server/src/domain/tax.ts: review them against current law, and reconcile with Console's P&L before filing. Grandfathering (31 Jan 2018) is not applied.
        </p>
      </Card>
      <Card
        title={`Realised trades, INR (${rows.length})`}
        action={
          <div className="flex gap-2">
            <select className="rounded-lg border border-line bg-canvas px-2 py-1.5 text-sm" value={fy} onChange={(e) => setFy(e.target.value)} aria-label="Filter by financial year">
              <option value="ALL">All years</option>
              {fys.map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
            <a className={btn} href={exportHref}>Export CSV</a>
          </div>
        }
      >
        <div className="overflow-x-auto">
          <table className="num w-full text-sm">
            <thead className="text-left text-xs text-muted">
              <tr>
                <th className="py-2 pr-3 font-medium">Symbol</th>
                <th className="px-3 font-medium">Bought</th>
                <th className="px-3 font-medium">Sold</th>
                <th className="px-3 text-right font-medium">Qty</th>
                <th className="px-3 text-right font-medium">Gain</th>
                <th className="pl-3 font-medium">Term</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 500).map((r, i) => (
                <tr key={i} className="border-t border-line">
                  <td className="py-2 pr-3 font-medium">{r.name ?? r.symbol}</td>
                  <td className="px-3 whitespace-nowrap">{r.buyDate}</td>
                  <td className="px-3 whitespace-nowrap">{r.sellDate}</td>
                  <td className="px-3 text-right">{r.qty}</td>
                  <td className={`px-3 text-right ${gainClass(r.gain)}`}>{fmtInr(r.gain)}</td>
                  <td className="pl-3">{r.term}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > 500 && <p className="mt-2 text-xs text-muted">Showing latest 500. Export CSV for the full list.</p>}
        </div>
      </Card>
    </div>
  );
}
