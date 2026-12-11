import { describe, expect, it, vi } from "vitest";
import { openDb } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { buildRsu, materialiseVests } from "../src/rsu.js";
import { yahooCloseOn } from "../src/ingest/quotes.js";

const H = { host: "127.0.0.1:8787", "content-type": "application/json" };
const mk = () => {
  const db = openDb(":memory:");
  const app = buildApp(db, {
    port: 8787,
    rates: async () => ({ USD: { rate: 90, date: "2026-12-08" } }),
    quote: async () => ({ price: 300, date: "2026-12-09", currency: "USD" }),
    // vest-day price: 100 on 2026-01-01, 150 on 2026-07-01
    closeOn: async (_s, d) => ({ price: d < "2026-06-01" ? 100 : 150, date: d, currency: "USD" }),
    fxOn: async (_c, d) => (d < "2026-06-01" ? 80 : 85),
  });
  return { db, app };
};
const grant = {
  symbol: "ibm", name: "IBM RSU", currency: "USD", grant: "2025 grant",
  vests: [{ date: "2026-01-01", units: 10 }, { date: "2026-07-01", units: 10 }, { date: "2027-01-01", units: 20 }, { date: "2027-07-01", units: 20 }],
};
const post = (app: ReturnType<typeof mk>["app"], b: object) => app.inject({ method: "POST", url: "/api/rsu", headers: H, payload: b });
const get = async (app: ReturnType<typeof mk>["app"]) => (await app.inject({ method: "GET", url: "/api/rsu", headers: H })).json();

describe("rsu", () => {
  it("splits total into vested and remaining by date, and finds the next vest", () => {
    const { db, app } = mk();
    return post(app, grant).then(() => {
      const s = buildRsu(db, { USD: { rate: 90, date: "x" } }, "2026-12-10");
      const p = s.positions[0]!;
      expect([p.total, p.vested, p.remaining]).toEqual([60, 20, 40]);
      expect(p.nextVest).toEqual({ date: "2027-01-01", units: 20 });
      expect(p.grants[0]!.vests.map((v) => v.vested)).toEqual([true, true, false, false]);
      expect(p.fx).toBe(90);
      // a vest dated today counts as vested
      expect(buildRsu(db, {}, "2027-01-01").positions[0]!.vested).toBe(40);
    });
  });

  it("future vests stay out of holdings and totals, and the stock gets priced", async () => {
    const { app } = mk();
    await post(app, grant);
    await app.inject({ method: "POST", url: "/api/sync/foreign-prices", headers: { host: H.host } });
    const p = (await app.inject({ method: "GET", url: "/api/portfolio", headers: H })).json();
    expect(p.holdings.find((x: { symbol: string }) => x.symbol === "IBM")?.qty).toBe(20); // only the two past vests
    const r = await get(app);
    expect(r.positions[0]).toMatchObject({ symbol: "IBM", price: 300, priceDate: "2026-12-09" });
  });

  it("edits and deletes a vest, and groups by grant label", async () => {
    const { app } = mk();
    await post(app, grant);
    await post(app, { ...grant, grant: "2026 grant", vests: [{ date: "2028-01-01", units: 5 }] });
    let r = await get(app);
    expect(r.positions[0].grants.map((g: { label: string }) => g.label).sort()).toEqual(["2025 grant", "2026 grant"]);
    const id = r.positions[0].grants[0].vests[0].id;
    expect((await app.inject({ method: "PUT", url: `/api/rsu/${id}`, headers: H, payload: { units: 12 } })).statusCode).toBe(204);
    expect((await app.inject({ method: "PUT", url: "/api/rsu/9999", headers: H, payload: { units: 1 } })).statusCode).toBe(404);
    expect((await app.inject({ method: "PUT", url: `/api/rsu/${id}`, headers: H, payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: "DELETE", url: `/api/rsu/${id}`, headers: { host: H.host } })).statusCode).toBe(204);
    r = await get(app);
    expect(r.positions[0].total).toBe(60 - 10 + 5);
  });

  it("validates input and refuses mixed currencies or INR", async () => {
    const { app } = mk();
    expect((await post(app, { ...grant, currency: "INR" })).statusCode).toBe(400);
    expect((await post(app, { ...grant, vests: [] })).statusCode).toBe(400);
    expect((await post(app, { ...grant, vests: [{ date: "01/01/2026", units: 1 }] })).statusCode).toBe(400);
    expect((await post(app, { ...grant, vests: [{ date: "2026-01-01", units: 0 }] })).statusCode).toBe(400);
    expect((await post(app, grant)).statusCode).toBe(201);
    expect((await post(app, { ...grant, currency: "EUR" })).statusCode).toBe(409);
    expect((await get(app)).positions[0].total).toBe(60);
  });

  it("puts vested units into Holdings at vest-day price and rate, net of withheld units; future vests stay out", async () => {
    const { app } = mk();
    const g = { ...grant, vests: [
      { date: "2026-01-01", units: 10, withheld: 4 },
      { date: "2026-07-01", units: 10, fmv: 160 },
      { date: "2099-01-01", units: 50 },
    ] };
    const res = await post(app, g);
    expect(res.json()).toMatchObject({ added: 3, inHoldings: 2, pending: [] });
    await app.inject({ method: "POST", url: "/api/sync/foreign-prices", headers: { host: H.host } });
    const p = (await app.inject({ method: "GET", url: "/api/portfolio", headers: H })).json();
    const h = p.holdings.find((x: { symbol: string }) => x.symbol === "IBM");
    expect(h.qty).toBe(16); // 6 + 10
    expect(h.usd.invested).toBeCloseTo(6 * 100 + 10 * 160, 2); // own price beats the market close
    expect(h.invested).toBeCloseTo(6 * 100 * 80 + 10 * 160 * 85, 1);
    expect(h.xirr).not.toBeNull(); // computed from the vest dates
    const r = await get(app);
    expect(r.positions[0]).toMatchObject({ total: 70, vested: 20, remaining: 50, inHoldings: 16 });
    expect(r.positions[0].grants[0].vests.map((v: { inHoldings: boolean }) => v.inHoldings)).toEqual([true, true, false]);
  });

  it("is idempotent and keeps a vest pending when its price cannot be fetched, then retries", async () => {
    const { db, app } = mk();
    await post(app, { ...grant, vests: [{ date: "2026-01-01", units: 10 }] });
    const deps = (ok: boolean) => ({
      closeOn: async () => { if (!ok) throw new Error("429"); return { price: 100, date: "2026-01-01", currency: "USD" }; },
      fxOn: async () => 80,
    });
    // already materialised by the POST: nothing more to do
    expect((await materialiseVests(db, deps(true))).created).toBe(0);
    const { db: db2, app: app2 } = mk();
    await post(app2, { ...grant, vests: [{ date: "2026-01-01", units: 10 }] });
    db2.exec("DELETE FROM transactions WHERE source = 'rsu'");
    const failed = await materialiseVests(db2, deps(false));
    expect(failed).toEqual({ created: 0, pending: ["IBM 2026-01-01"] });
    expect((await materialiseVests(db2, deps(true))).created).toBe(1);
    expect((await materialiseVests(db2, deps(true))).created).toBe(0);
  });

  it("rejects a quote in another currency", async () => {
    const { db, app } = mk();
    await post(app, { ...grant, vests: [{ date: "2099-01-01", units: 1 }] });
    db.exec("UPDATE rsu_vests SET vest_date = '2026-01-01'");
    const r = await materialiseVests(db, { closeOn: async () => ({ price: 5, date: "2026-01-01", currency: "GBp" }), fxOn: async () => 1 });
    expect(r.created).toBe(0);
    expect(r.pending).toHaveLength(1);
  });

  it("editing or deleting a vest rebuilds or removes its Holdings entry", async () => {
    const { app } = mk();
    await post(app, { ...grant, vests: [{ date: "2026-01-01", units: 10 }] });
    const id = (await get(app)).positions[0].grants[0].vests[0].id;
    expect((await app.inject({ method: "PUT", url: `/api/rsu/${id}`, headers: H, payload: { withheld: 5 } })).statusCode).toBe(204);
    let p = (await app.inject({ method: "GET", url: "/api/portfolio", headers: H })).json();
    expect(p.holdings[0].qty).toBe(5);
    expect((await app.inject({ method: "PUT", url: `/api/rsu/${id}`, headers: H, payload: { withheld: 10 } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: `/api/rsu/${id}`, headers: H, payload: { fmv: 120 } })).statusCode).toBe(204);
    p = (await app.inject({ method: "GET", url: "/api/portfolio", headers: H })).json();
    expect(p.holdings[0].usd.invested).toBeCloseTo(5 * 120, 2);
    await app.inject({ method: "DELETE", url: `/api/rsu/${id}`, headers: { host: H.host } });
    p = (await app.inject({ method: "GET", url: "/api/portfolio", headers: H })).json();
    expect(p.holdings).toHaveLength(0);
  });

  it("the scheduled sync materialises due vests", async () => {
    const { db, app } = mk();
    await post(app, { ...grant, vests: [{ date: "2099-01-01", units: 10 }] });
    db.exec("UPDATE rsu_vests SET vest_date = '2026-01-01'");
    const r = await app.inject({ method: "POST", url: "/api/sync/all", headers: { host: H.host } });
    expect(r.json().jobs.rsu).toMatchObject({ updated: 1, failed: [], error: null });
  });
});

describe("rsu: selling and vest-day close", () => {
  it("RSU shares can be sold against the RSU holding, and stay separate from ESPP shares of the same ticker", async () => {
    const { app } = mk();
    await post(app, { ...grant, vests: [{ date: "2026-01-01", units: 10 }] });
    const t = (extra: object) => app.inject({ method: "POST", url: "/api/transactions", headers: H, payload: { symbol: "IBM", assetClass: "FOREIGN_EQUITY", date: "2026-06-01", qty: 4, price: 200, currency: "USD", fx: 85, ...extra } });
    expect((await t({ side: "SELL", pool: "RSU" })).statusCode).toBe(201);
    expect((await t({ side: "BUY", date: "2025-01-01", qty: 3 })).statusCode).toBe(201); // ESPP
    const p = (await app.inject({ method: "GET", url: "/api/portfolio", headers: H })).json();
    const q = p.holdings.map((h: { qty: number }) => h.qty).sort((a: number, b: number) => a - b);
    expect(q).toEqual([3, 6]);
    expect(p.realized).toHaveLength(1);
  });

  const chart = (ts: number[], close: (number | null)[], currency = "USD") =>
    new Response(JSON.stringify({ chart: { result: [{ meta: { currency }, timestamp: ts, indicators: { quote: [{ close }] } }] } }), { status: 200 });
  const day = (d: string) => Date.parse(`${d}T14:30:00Z`) / 1000;

  it("takes the last close on or before the date, skipping gaps", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => chart([day("2026-03-12"), day("2026-03-13"), day("2026-03-16")], [240, null, 250])));
    try {
      expect((await yahooCloseOn("IBM", "2026-03-16")).price).toBe(250);
      expect((await yahooCloseOn("IBM", "2026-03-14")).price).toBe(240); // Saturday: Friday has no close, use Thursday
      await expect(yahooCloseOn("IBM", "2026-03-01")).rejects.toThrow();
      await expect(yahooCloseOn("../x", "2026-03-01")).rejects.toThrow();
      await expect(yahooCloseOn("IBM", "bad")).rejects.toThrow();
    } finally { vi.unstubAllGlobals(); }
  });

  it("rejects malformed responses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    try { await expect(yahooCloseOn("IBM", "2026-03-16")).rejects.toThrow(); } finally { vi.unstubAllGlobals(); }
  });
});


describe("editing hand-entered foreign transactions", () => {
  const espp = { symbol: "IBM", assetClass: "FOREIGN_EQUITY", date: "2025-06-30", side: "BUY", qty: 10, price: 200, currency: "USD", fx: 90 };
  const add = async (app: ReturnType<typeof mk>["app"], b: object = espp) =>
    (await app.inject({ method: "POST", url: "/api/transactions", headers: H, payload: b })).json().id as number;
  const put = (app: ReturnType<typeof mk>["app"], id: number, b: object) => app.inject({ method: "PUT", url: `/api/transactions/${id}`, headers: H, payload: b });
  const holding = async (app: ReturnType<typeof mk>["app"], pool: string | null = "MANUAL") =>
    (await app.inject({ method: "GET", url: "/api/portfolio", headers: H })).json().holdings.find((h: { pool: string | null }) => h.pool === pool);

  it("flags the pool on each holding, and lists transactions in the holding's currency", async () => {
    const { app } = mk();
    await add(app);
    await post(app, { ...grant, vests: [{ date: "2026-01-01", units: 10 }] });
    const e = await holding(app, "MANUAL");
    expect((await holding(app, "RSU")).qty).toBe(10);
    const list = (await app.inject({ method: "GET", url: `/api/instruments/${e.instrumentId}/transactions`, headers: H })).json();
    expect(list.currency).toBe("USD");
    expect(list.rows[0]).toMatchObject({ price: 200, fx: 90, editable: true, source: "manual" });
  });

  it("edits price in USD, keeping the stored rate, and updates the cost", async () => {
    const { app } = mk();
    const id = await add(app);
    expect((await put(app, id, { price: 250, qty: 8 })).statusCode).toBe(204);
    const h = await holding(app);
    expect(h.qty).toBe(8);
    expect(h.usd.invested).toBeCloseTo(8 * 250, 2);
    expect(h.invested).toBeCloseTo(8 * 250 * 90, 1);
  });

  it("changing the date fetches that day's rate, unless one is given", async () => {
    const { app } = mk();
    const id = await add(app);
    await put(app, id, { date: "2026-08-01" }); // fxOn stub: 85 after June 2026
    expect((await holding(app)).invested).toBeCloseTo(10 * 200 * 85, 1);
    await put(app, id, { fx: 88 });
    expect((await holding(app)).invested).toBeCloseTo(10 * 200 * 88, 1);
  });

  it("refuses to edit imported or RSU rows, validates input, and 404s", async () => {
    const { app } = mk();
    await post(app, { ...grant, vests: [{ date: "2026-01-01", units: 10 }] });
    const rsuInst = (await holding(app, "RSU")).instrumentId;
    const rsuRow = (await app.inject({ method: "GET", url: `/api/instruments/${rsuInst}/transactions`, headers: H })).json().rows[0];
    expect(rsuRow.editable).toBe(false);
    expect((await put(app, rsuRow.id, { price: 1 })).statusCode).toBe(409);
    const id = await add(app);
    expect((await put(app, id, {})).statusCode).toBe(400);
    expect((await put(app, id, { qty: 0 })).statusCode).toBe(400);
    expect((await put(app, id, { date: "x" })).statusCode).toBe(400);
    expect((await put(app, 9999, { qty: 1 })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/instruments/9999/transactions", headers: H })).statusCode).toBe(404);
  });

  it("a rupee manual entry can be edited too, with no rate involved", async () => {
    const { app } = mk();
    const id = await add(app, { symbol: "SGB1", assetClass: "SGB", date: "2024-01-01", side: "BUY", qty: 2, price: 6000 });
    expect((await put(app, id, { price: 6500 })).statusCode).toBe(204);
    const inr = (await app.inject({ method: "GET", url: "/api/portfolio", headers: H })).json().holdings.find((h: { symbol: string }) => h.symbol === "SGB1");
    expect(inr.invested).toBe(13000);
    expect(inr.pool).toBeNull();
  });
});
