import { afterEach, describe, expect, it, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { openDb, one, run } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { setPriceIfNotOlder } from "../src/prices.js";
import { createSyncService, syncForeignPrices, syncIndianPrices, syncMfNavs, type SyncDeps } from "../src/sync.js";
import type { QuoteFetcher } from "../src/ingest/quotes.js";

function seed(db: DatabaseSync) {
  const ins = (key: string, symbol: string, cls: string, cur: string, isin: string | null) =>
    Number(run(db, "INSERT INTO instruments (key, symbol, isin, asset_class, currency) VALUES (?,?,?,?,?)", key, symbol, isin, cls, cur).lastInsertRowid);
  const txn = (id: number) =>
    run(db, "INSERT INTO transactions (instrument_id, date, side, qty, price, source) VALUES (?, '2024-01-01', 'BUY', 1, 100, 'test')", id);
  const ids = {
    us: ins("AMD", "AMD", "EQUITY", "USD", null),
    nse: ins("INE001", "RELIANCE", "EQUITY", "INR", "INE001"),
    nseBroker: ins("INE002", "TCS", "EQUITY", "INR", "INE002"),
    fd: ins("FD1", "FD1", "FD", "INR", null),
    mf: ins("INF001", "SOMEFUND", "MF_EQUITY", "INR", "INF001"),
  };
  txn(ids.us); txn(ids.nse); txn(ids.fd); txn(ids.mf);
  run(db, "INSERT INTO broker_holdings (instrument_id, qty, avg_price, updated_at) VALUES (?, 1, 100, '2026-01-01')", ids.nseBroker);
  return ids;
}

const priceOf = (db: DatabaseSync, id: number) => one(db, "SELECT price, date, source FROM prices WHERE instrument_id = ?", id);

const okQuote = (price: number, date = "2026-12-09"): QuoteFetcher => async (_s, market) => ({
  price, date, currency: market === "NSE" ? "INR" : "USD",
});

const deps = (over: Partial<SyncDeps> = {}): SyncDeps => ({
  quote: okQuote(10),
  closeOn: async () => ({ price: 100, date: "2026-01-01", currency: "USD" }),
  fxOn: async () => 90,
  fetchNavs: async () => [{ isin: "INF001", nav: 55, date: "2026-12-08", name: "x" }] as never,
  ...over,
});

describe("price writes", () => {
  it("never lets an older-dated price replace a newer one", () => {
    const db = openDb(":memory:");
    const { us } = seed(db);
    setPriceIfNotOlder(db, us, 200, "2026-12-09", "yahoo");
    setPriceIfNotOlder(db, us, 150, "2026-12-01", "yahoo");
    expect(priceOf(db, us)).toMatchObject({ price: 200, date: "2026-12-09" });
    setPriceIfNotOlder(db, us, 210, "2026-12-09", "yahoo");
    expect(priceOf(db, us)).toMatchObject({ price: 210 });
  });
});

describe("sync jobs", () => {
  it("foreign job prices only non-INR instruments", async () => {
    const db = openDb(":memory:");
    const ids = seed(db);
    const res = await syncForeignPrices(db, deps());
    expect(res).toMatchObject({ updated: 1, failed: [] });
    expect(priceOf(db, ids.us)).toMatchObject({ price: 10 });
    expect(priceOf(db, ids.nse)).toBeUndefined();
  });

  it("indian job touches only INR equities, including broker-only holdings", async () => {
    const db = openDb(":memory:");
    const ids = seed(db);
    const quote = vi.fn(okQuote(500));
    const res = await syncIndianPrices(db, deps({ quote }));
    expect(res.updated).toBe(2);
    expect(quote).toHaveBeenCalledTimes(2);
    expect(quote.mock.calls.every((c) => c[1] === "NSE")).toBe(true);
    expect(priceOf(db, ids.nse)).toMatchObject({ price: 500, source: "yahoo" });
    expect(priceOf(db, ids.nseBroker)).toMatchObject({ price: 500 });
    expect(priceOf(db, ids.fd)).toBeUndefined();
    expect(priceOf(db, ids.mf)).toBeUndefined();
    expect(priceOf(db, ids.us)).toBeUndefined();
  });

  it("a failed quote keeps the old price and is reported", async () => {
    const db = openDb(":memory:");
    const ids = seed(db);
    setPriceIfNotOlder(db, ids.nse, 400, "2026-12-01", "kite");
    const quote: QuoteFetcher = async (s) => {
      if (s === "RELIANCE") throw new Error("429");
      return { price: 7, date: "2026-12-09", currency: "INR" };
    };
    const warn = vi.fn();
    const res = await syncIndianPrices(db, deps({ quote, warn }));
    expect(res.failed).toEqual(["RELIANCE"]);
    expect(res.updated).toBe(1);
    expect(priceOf(db, ids.nse)).toMatchObject({ price: 400, source: "kite" });
    expect(priceOf(db, ids.nseBroker)).toMatchObject({ price: 7 });
  });

  it("rejects a quote in the wrong currency", async () => {
    const db = openDb(":memory:");
    const ids = seed(db);
    const quote: QuoteFetcher = async () => ({ price: 1, date: "2026-12-09", currency: "GBp" });
    const res = await syncForeignPrices(db, deps({ quote }));
    expect(res).toMatchObject({ updated: 0, failed: ["AMD"] });
    expect(priceOf(db, ids.us)).toBeUndefined();
  });

  it("mf job sets NAVs by ISIN", async () => {
    const db = openDb(":memory:");
    const ids = seed(db);
    const res = await syncMfNavs(db, deps());
    expect(res.updated).toBe(1);
    expect(priceOf(db, ids.mf)).toMatchObject({ price: 55, source: "amfi" });
  });
});

describe("sync service", () => {
  afterEach(() => vi.useRealTimers());

  it("one failing job does not stop the others", async () => {
    const db = openDb(":memory:");
    const ids = seed(db);
    const svc = createSyncService(db, deps({ fetchNavs: async () => { throw new Error("down"); } }), 0);
    await svc.runAll(false);
    const s = svc.status();
    expect(s.jobs.mf).toMatchObject({ updated: 0, error: "Could not fetch prices" });
    expect(s.jobs.foreign?.updated).toBe(1);
    expect(s.jobs.indian?.updated).toBe(2);
    expect(priceOf(db, ids.us)).toBeDefined();
  });

  it("overlapping runs share a single execution", async () => {
    const db = openDb(":memory:");
    seed(db);
    let calls = 0;
    const quote: QuoteFetcher = async (_s, m) => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return { price: 1, date: "2026-12-09", currency: m === "NSE" ? "INR" : "USD" };
    };
    const svc = createSyncService(db, deps({ quote }), 0);
    const a = svc.runAll(false);
    expect(svc.status().running).toBe(true);
    const b = svc.runAll(true);
    await Promise.all([a, b]);
    expect(calls).toBe(3); // 1 US + 2 NSE, once
    expect(svc.status().running).toBe(false);
  });

  it("skips the daily NAV job when it ran recently unless forced", async () => {
    const db = openDb(":memory:");
    seed(db);
    const fetchNavs = vi.fn(async () => [{ isin: "INF001", nav: 55, date: "2026-12-08", name: "x" }] as never);
    const svc = createSyncService(db, deps({ fetchNavs }), 0);
    await svc.runAll(false);
    await svc.runAll(false);
    expect(fetchNavs).toHaveBeenCalledTimes(1);
    await svc.runAll(true);
    expect(fetchNavs).toHaveBeenCalledTimes(2);
  });

  it("retries the NAV job on the next run after an error", async () => {
    const db = openDb(":memory:");
    seed(db);
    const fetchNavs = vi.fn(async () => { throw new Error("down"); });
    const svc = createSyncService(db, deps({ fetchNavs }), 0);
    await svc.runAll(false);
    await svc.runAll(false);
    expect(fetchNavs).toHaveBeenCalledTimes(2);
  });

  it("does not schedule anything when the interval is 0, and stops cleanly", () => {
    vi.useFakeTimers();
    const db = openDb(":memory:");
    const svc = createSyncService(db, deps(), 0);
    svc.start();
    expect(svc.status().nextRunAt).toBeNull();
    const on = createSyncService(db, deps(), 30);
    on.start();
    expect(on.status().nextRunAt).not.toBeNull();
    on.stop();
    expect(on.status().nextRunAt).toBeNull();
  });
});

describe("manual foreign stock (ESPP)", () => {
  const H = { host: "127.0.0.1:8787", "content-type": "application/json" };
  const mkApp = () => buildApp(openDb(":memory:"), {
    port: 8787,
    rates: async () => ({ USD: { rate: 90, date: "2026-12-08" } }),
    quote: async () => ({ price: 289.4, date: "2026-12-08", currency: "USD" }),
  });
  const body = { symbol: "ibm", name: "IBM ESPP", assetClass: "FOREIGN_EQUITY", date: "2025-06-30", side: "BUY", qty: 24.264, price: 212.77, currency: "USD", fx: 92.5 };
  const post = (app: ReturnType<typeof mkApp>, b: object) => app.inject({ method: "POST", url: "/api/transactions", headers: H, payload: b });

  it("stores cost in INR with the supplied rate, keeps USD figures, and gets priced from the ticker", async () => {
    const app = mkApp();
    expect((await post(app, body)).statusCode).toBe(201);
    await app.inject({ method: "POST", url: "/api/sync/foreign-prices", headers: { host: H.host } });
    const p = (await app.inject({ method: "GET", url: "/api/portfolio", headers: H })).json();
    const h = p.holdings.find((x: { symbol: string }) => x.symbol === "IBM");
    expect(h.currency).toBe("USD");
    expect(h.usd.invested).toBeCloseTo(24.264 * 212.77, 2);
    expect(h.usd.value).toBeCloseTo(24.264 * 289.4, 2);
    expect(h.invested).toBeCloseTo(24.264 * 212.77 * 92.5, 1);
  });

  it("a second buy adds to the same holding", async () => {
    const app = mkApp();
    await post(app, body);
    await post(app, { ...body, date: "2025-12-31", qty: 1 });
    const p = (await app.inject({ method: "GET", url: "/api/portfolio", headers: H })).json();
    expect(p.holdings.filter((x: { symbol: string }) => x.symbol === "IBM")).toHaveLength(1);
    expect(p.holdings.find((x: { symbol: string }) => x.symbol === "IBM").qty).toBeCloseTo(25.264, 6);
  });

  it("rejects a foreign currency on a non-foreign asset class, and bad currency codes", async () => {
    const app = mkApp();
    expect((await post(app, { ...body, assetClass: "GOLD" })).statusCode).toBe(400);
    expect((await post(app, { ...body, currency: "usd1" })).statusCode).toBe(400);
  });

  it("refuses to mix currencies on one holding", async () => {
    const app = mkApp();
    await post(app, body);
    expect((await post(app, { ...body, currency: "EUR", fx: 100 })).statusCode).toBe(409);
  });

  it("returns 502 and writes nothing when the market rate is unavailable and none was given", async () => {
    vi.stubGlobal("fetch", async () => { throw new Error("offline"); });
    try {
      const app = mkApp();
      const { fx: _fx, ...noFx } = body;
      expect((await post(app, noFx)).statusCode).toBe(502);
      const p = (await app.inject({ method: "GET", url: "/api/portfolio", headers: H })).json();
      expect(p.holdings).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("xirr for brand-new holdings", () => {
  it("leaves a holding bought today out of XIRR, so it cannot distort the total", async () => {
    const H = { host: "127.0.0.1:8787", "content-type": "application/json" };
    const app = buildApp(openDb(":memory:"), { port: 8787, rates: async () => ({ USD: { rate: 90, date: "x" } }), quote: async () => ({ price: 300, date: "2026-12-08", currency: "USD" }) });
    const today = new Date().toISOString().slice(0, 10);
    await app.inject({ method: "POST", url: "/api/transactions", headers: H, payload: { symbol: "IBM", assetClass: "FOREIGN_EQUITY", date: today, side: "BUY", qty: 1, price: 200, currency: "USD", fx: 90 } });
    await app.inject({ method: "POST", url: "/api/sync/foreign-prices", headers: { host: H.host } });
    const p = (await app.inject({ method: "GET", url: "/api/portfolio", headers: H })).json();
    expect(p.holdings[0].xirr).toBeNull();
    expect(p.totals.xirr).toBeNull();
    expect(p.holdings[0].value).toBeGreaterThan(0);
  });
});

describe("next auto-update time", () => {
  afterEach(() => vi.useRealTimers());

  it("is one interval after each run, and advances as the timer fires", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-10T10:00:00Z") });
    const db = openDb(":memory:");
    const svc = createSyncService(db, deps(), 30);
    svc.start();
    expect(svc.status().nextRunAt).toBe("2026-12-10T10:00:03.000Z"); // first run shortly after start
    await vi.advanceTimersByTimeAsync(3_000);
    expect(svc.status().nextRunAt).toBe("2026-12-10T10:30:03.000Z");
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(svc.status().nextRunAt).toBe("2026-12-10T11:00:03.000Z");
    svc.stop();
    expect(svc.status().nextRunAt).toBeNull();
  });

  it("calling start twice does not double the schedule", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-10T10:00:00Z") });
    const db = openDb(":memory:");
    seed(db);
    const quote = vi.fn(okQuote(1));
    const svc = createSyncService(db, deps({ quote }), 30);
    svc.start();
    svc.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(quote).toHaveBeenCalledTimes(3); // 1 US + 2 NSE, once
    svc.stop();
  });
});

