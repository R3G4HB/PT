import { describe, expect, it } from "vitest";
import { parseBulk } from "../../web/src/bulkParse.js";
import { openDb } from "../src/db.js";
import { buildApp } from "../src/app.js";

const H = { host: "127.0.0.1:8787", "content-type": "application/json" };
const mk = (rate = 90) => buildApp(openDb(":memory:"), {
  port: 8787,
  rates: async () => ({ USD: { rate: 92, date: "2026-12-09" } }),
  quote: async () => ({ price: 300, date: "2026-12-09", currency: "USD" }),
  fxOn: async () => rate,
  fxRange: async (c) => new Map([[c, [["2020-01-01", rate]]]]), // flat rate for every date and currency
});
const bulk = (app: ReturnType<typeof mk>, b: object) => app.inject({ method: "POST", url: "/api/transactions/bulk", headers: H, payload: b });
const portfolio = async (app: ReturnType<typeof mk>) => (await app.inject({ method: "GET", url: "/api/portfolio", headers: H })).json();

describe("parseBulk", () => {
  it("reads months, full dates, tabs and spreadsheet pastes", () => {
    expect(parseBulk("2026-02, 1.136, 201.79\n2026-03-15\t1.08\t203.68\n2024-12 0.847 186.79 84.1")).toEqual({
      entries: [
        { date: "2026-02-28", qty: 1.136, price: 201.79 },
        { date: "2026-03-15", qty: 1.08, price: 203.68 },
        { date: "2024-12-31", qty: 0.847, price: 186.79, fx: 84.1 },
      ],
    });
    expect(parseBulk("2024-02, 1, 1")).toMatchObject({ entries: [{ date: "2024-02-29" }] }); // leap year
  });

  it("rejects bad lines and says which one", () => {
    for (const t of ["", "2026-13, 1, 1", "2026-02-30, 1, 1", "2026-02, 0, 5", "2026-02, 1", "2026-02, 1, x", "2026-02, 1, 2, 3, 4", "Jan, 1, 2", "2026-02, 1, -5", "2026-02, 1, 2, 0"]) {
      expect(parseBulk(t), t).toHaveProperty("error");
    }
    expect((parseBulk("2026-01, 1, 1\nnope") as { error: string }).error).toContain("Line 2");
  });
});

describe("bulk purchases", () => {
  const entries = [
    { date: "2024-07-31", qty: 0.953, price: 163.43 },
    { date: "2024-08-31", qty: 0.948, price: 170.39 },
  ];

  it("adds each purchase at that day's rate, in the holding's currency", async () => {
    const app = mk();
    const r = await bulk(app, { symbol: "ibm", currency: "USD", pool: "MANUAL", entries });
    expect(r.json()).toEqual({ added: 2, duplicates: 0 });
    const h = (await portfolio(app)).holdings[0];
    expect(h.qty).toBeCloseTo(1.901, 6);
    expect(h.usd.invested).toBeCloseTo(0.953 * 163.43 + 0.948 * 170.39, 4);
    expect(h.invested).toBeCloseTo((0.953 * 163.43 + 0.948 * 170.39) * 90, 3);
    expect(h.pool).toBe("MANUAL");
  });

  it("uses a given rate instead of the market rate", async () => {
    const app = mk();
    await bulk(app, { symbol: "IBM", currency: "USD", entries: [{ ...entries[0], fx: 100 }] });
    expect((await portfolio(app)).holdings[0].invested).toBeCloseTo(0.953 * 163.43 * 100, 3);
  });

  it("pasting the same months twice does not double them", async () => {
    const app = mk();
    await bulk(app, { symbol: "IBM", currency: "USD", entries });
    const r = await bulk(app, { symbol: "IBM", currency: "USD", entries });
    expect(r.json()).toEqual({ added: 0, duplicates: 2 });
    expect((await portfolio(app)).holdings[0].qty).toBeCloseTo(1.901, 6);
  });

  it("is all-or-nothing when rates are missing, and validates input", async () => {
    const app = buildApp(openDb(":memory:"), { port: 8787, fxOn: async () => 90 });
    const down = (await import("vitest")).vi;
    down.stubGlobal("fetch", async () => { throw new Error("offline"); });
    try {
      expect((await bulk(app, { symbol: "IBM", currency: "USD", entries })).statusCode).toBe(502);
      expect((await portfolio(app)).holdings).toHaveLength(0);
    } finally { down.unstubAllGlobals(); }
    const ok = mk();
    expect((await bulk(ok, { symbol: "IBM", currency: "INR", entries })).statusCode).toBe(400);
    expect((await bulk(ok, { symbol: "IBM", currency: "USD", entries: [] })).statusCode).toBe(400);
    expect((await bulk(ok, { symbol: "IBM", currency: "USD", entries: [{ date: "x", qty: 1, price: 1 }] })).statusCode).toBe(400);
    await bulk(ok, { symbol: "IBM", currency: "USD", entries });
    expect((await bulk(ok, { symbol: "IBM", currency: "EUR", entries: [{ ...entries[0], date: "2025-01-01" }] })).statusCode).toBe(409);
  });
});

describe("ESPP + RSU combined XIRR", () => {
  it("each holding carries the XIRR of the pair together", async () => {
    const app = mk();
    await bulk(app, { symbol: "IBM", currency: "USD", pool: "MANUAL", entries: [{ date: "2025-01-15", qty: 10, price: 200 }] });
    await bulk(app, { symbol: "IBM", currency: "USD", pool: "RSU", entries: [{ date: "2025-06-15", qty: 5, price: 250 }] });
    await app.inject({ method: "POST", url: "/api/sync/foreign-prices", headers: { host: H.host } });
    const hs = (await portfolio(app)).holdings;
    expect(hs).toHaveLength(2);
    expect(hs[0].groupXirr).not.toBeNull();
    expect(hs[0].groupXirr).toBe(hs[1].groupXirr);
    expect(hs[0].xirr).not.toBe(hs[0].groupXirr);
  });
});

describe("historical ESPP data", () => {
  // Monthly purchases as given: year totals and the overall average must come out as in the source sheet.
  const y2026 = [[0.855, 258.2], [1.136, 201.79], [1.08, 203.68], [1.128, 194.02], [0.893, 244.10], [0.938, 235.32], [1.274, 187.58], [1.231, 198.96], [1.299, 187.4], [1.122, 218.58]];
  const y2025 = [[0.698, 216.39], [0.736, 212.23], [0.756, 209.69], [0.791, 202.65], [0.864, 219.82], [0.762, 248.55], [0.824, 217.69], [0.889, 207.06], [0.761, 240.78], [0.7, 261.44], [0.08, 260.44], [0.09, 254.04]];
  const y2024 = [[0.953, 163.43], [0.948, 170.39], [0.863, 187.15], [0.921, 174.95], [0.825, 194.46], [0.847, 186.79]];
  const tot = (rows: number[][]) => rows.reduce((s, [q]) => s + q!, 0);
  const avg = (rows: number[][]) => rows.reduce((s, [q, p]) => s + q! * p!, 0) / tot(rows);

  it("matches the totals and averages on the sheet", () => {
    expect(tot(y2026)).toBeCloseTo(10.956, 6);
    expect(tot(y2025)).toBeCloseTo(7.951, 6);
    expect(tot(y2024)).toBeCloseTo(5.357, 6);
    // The sheet's "price" per year is the simple mean of the monthly prices, not weighted by units.
    const mean = (rows: number[][]) => rows.reduce((s, [, p]) => s + p!, 0) / rows.length;
    expect(mean(y2026)).toBeCloseTo(212.96, 1);
    expect(mean(y2025)).toBeCloseTo(229.23, 1);
    expect(mean(y2024)).toBeCloseTo(179.53, 1);
    const all = [...y2026, ...y2025, ...y2024];
    expect(tot(all)).toBeCloseTo(24.264, 6);
    // ...so the true unit-weighted cost differs from 212.77, and loading the months changes invested value.
    expect(avg(all)).not.toBeCloseTo(212.77, 0);
  });
});

import { buildRows, combine } from "../../web/src/group.js";

describe("grouping ESPP and RSU under one parent", () => {
  const mkPart = (over: Record<string, unknown>) => ({
    instrumentId: 1, symbol: "IBM", name: null, assetClass: "FOREIGN_EQUITY", currency: "USD", qty: 10, avgCost: 0, invested: 1000, price: 300,
    priceDate: null, nativePrice: 3, value: 3000, unrealized: 2000, unrealizedPct: 2, usd: { avgCost: 10, invested: 100, price: 3, value: 300, unrealized: 200, unrealizedPct: 2 },
    xirr: 0.1, groupXirr: 0.2, pool: "MANUAL", basis: "ledger", warnings: [], ...over,
  }) as never;

  it("adds the parts up, in INR and USD, and uses the shared XIRR", () => {
    const g = combine([mkPart({}), mkPart({ instrumentId: 2, pool: "RSU", qty: 5, invested: 500, value: 1500, unrealized: 1000, usd: { avgCost: 20, invested: 50, price: 3, value: 150, unrealized: 100, unrealizedPct: 2 }, warnings: ["w"] })]);
    expect(g).toMatchObject({ qty: 15, invested: 1500, value: 4500, unrealized: 3000, xirr: 0.2, name: "IBM ESPP + RSU", warnings: ["w"] });
    expect(g.avgCost).toBeCloseTo(100, 6);
    expect(g.unrealizedPct).toBeCloseTo(2, 6);
    expect(g.usd).toMatchObject({ invested: 150, value: 450, unrealized: 300 });
  });

  it("an unknown part makes the total unknown instead of understating it", () => {
    const g = combine([mkPart({}), mkPart({ instrumentId: 2, pool: "RSU", value: null, unrealized: null, usd: null })]);
    expect(g.value).toBeNull();
    expect(g.unrealized).toBeNull();
    expect(g.usd).toBeNull();
  });

  it("groups only pooled holdings of the same ticker and currency, ESPP first", () => {
    const other = mkPart({ instrumentId: 9, symbol: "VOO", pool: null });
    const rows = buildRows([mkPart({ instrumentId: 2, pool: "RSU" }), other, mkPart({ instrumentId: 1 }), mkPart({ instrumentId: 5, currency: "EUR" })]);
    expect(rows).toHaveLength(3);
    const ibm = rows.find((r) => r.key === "group:USD:IBM")!;
    expect(ibm.parts!.map((p) => p.pool)).toEqual(["MANUAL", "RSU"]);
    expect(rows.find((r) => r.key === "9")!.parts).toBeNull();
    expect(rows.find((r) => r.key === "group:EUR:IBM")!.parts).toHaveLength(1);
  });
});
