import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { parseTradeCsv } from "../src/ingest/consoleCsv.js";
import { parseNavAll } from "../src/ingest/amfi.js";

const PORT = 8787;
const headers = { host: `127.0.0.1:${PORT}`, "content-type": "application/json" };
const mk = () => buildApp(openDb(":memory:"), { port: PORT, rates: async () => ({ USD: { rate: 90, date: "2026-12-08" } }) });

const CSV = `symbol,isin,trade_date,exchange,segment,series,trade_type,quantity,price,trade_id,order_id,order_execution_time
INFY,INE009A01021,2022-01-10,NSE,EQ,EQ,buy,10,1500,111,o1,2022-01-10T10:00:00
INFY,INE009A01021,2022-01-10,NSE,EQ,EQ,buy,5,1500,112,o2,2022-01-10T10:00:00
INFY,INE009A01021,2023-03-01,NSE,EQ,EQ,sell,8,1400,113,o3,2023-03-01T10:00:00
bad row,,31/02/2024,NSE,EQ,EQ,hold,x,y,114,o4,
`;

describe("csv parser", () => {
  it("parses good rows and reports bad ones without throwing", () => {
    const r = parseTradeCsv(CSV);
    expect(r.rows).toHaveLength(3);
    expect(r.errors).toHaveLength(1);
    expect(r.rows[0]).toMatchObject({ symbol: "INFY", isin: "INE009A01021", side: "BUY", assetClass: "EQUITY" });
  });
  it("rejects non-csv gracefully", () => {
    expect(parseTradeCsv('a,"b\n"c').rows).toHaveLength(0);
  });
});

describe("amfi parser", () => {
  it("parses NAVAll lines", () => {
    const txt = "Scheme Code;ISIN Div Payout/ISIN Growth;ISIN Div Reinvestment;Scheme Name;Net Asset Value;Date\n119551;INF209KA12Z1;-;Fund A;123.45;05-Dec-2025\n";
    const r = parseNavAll(txt);
    expect(r).toEqual([{ isin: "INF209KA12Z1", name: "Fund A", nav: 123.45, date: "2025-12-05" }]);
  });
  it("parses the current layout with Plan and Option columns", () => {
    const txt = "Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date\n125354;INF846K01K35;-;Axis Small Cap Fund;Direct Plan;Growth Option;139.92;08-Dec-2026\n";
    expect(parseNavAll(txt)).toEqual([{ isin: "INF846K01K35", name: "Axis Small Cap Fund", nav: 139.92, date: "2026-12-08" }]);
  });
});

describe("api", () => {
  it("rejects foreign Host headers", async () => {
    const app = mk();
    const res = await app.inject({ method: "GET", url: "/api/health", headers: { host: "evil.example.com" } });
    expect(res.statusCode).toBe(403);
  });

  it("imports csv idempotently and computes portfolio", async () => {
    const app = mk();
    const post = () => app.inject({ method: "POST", url: "/api/import/csv", headers, payload: { content: CSV } });
    const first = (await post()).json();
    expect(first).toMatchObject({ added: 3, duplicates: 0, errorCount: 1 });
    const second = (await post()).json();
    expect(second).toMatchObject({ added: 0, duplicates: 3 });

    const p = (await app.inject({ method: "GET", url: "/api/portfolio", headers })).json();
    expect(p.holdings).toHaveLength(1);
    expect(p.holdings[0]).toMatchObject({ symbol: "INFY", qty: 7 });
    expect(p.realized).toHaveLength(1);
    expect(p.realized[0].gain).toBeCloseTo(8 * (1400 - 1500), 6);
    expect(p.holdings[0].warnings.join()).toContain("No price");

    await app.inject({ method: "PUT", url: `/api/prices/${p.holdings[0].instrumentId}`, headers, payload: { price: 1800 } });
    const p2 = (await app.inject({ method: "GET", url: "/api/portfolio", headers })).json();
    expect(p2.holdings[0].value).toBe(7 * 1800);
    expect(p2.totals.xirr).not.toBeNull();
    expect(p2.taxByFy).toHaveLength(1);
  });

  it("validates manual transactions and hides internals in errors", async () => {
    const app = mk();
    const bad = await app.inject({ method: "POST", url: "/api/transactions", headers, payload: { symbol: "X", qty: -1 } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: "Invalid request" });
    const ok = await app.inject({
      method: "POST", url: "/api/transactions", headers,
      payload: { symbol: "SGB2031", assetClass: "SGB", date: "2024-01-05", side: "BUY", qty: 4, price: 6200 },
    });
    expect(ok.statusCode).toBe(201);
  });

  it("neutralises formula injection in csv export", async () => {
    const app = mk();
    await app.inject({ method: "POST", url: "/api/transactions", headers, payload: { symbol: "=CMD", assetClass: "OTHER", date: "2020-01-01", side: "BUY", qty: 1, price: 10 } });
    await app.inject({ method: "POST", url: "/api/transactions", headers, payload: { symbol: "=CMD", assetClass: "OTHER", date: "2020-02-01", side: "SELL", qty: 1, price: 20 } });
    const res = await app.inject({ method: "GET", url: "/api/export/realized.csv", headers });
    expect(res.body).toContain("'=CMD");
  });

  it("refuses kite login when unconfigured", async () => {
    const app = mk();
    const res = await app.inject({ method: "GET", url: "/api/kite/login", headers });
    expect(res.statusCode).toBe(400);
  });
});
