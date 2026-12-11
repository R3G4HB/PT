import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openDb } from "../src/db.js";
import { buildApp } from "../src/app.js";
import { parseIbkrTrades, currencyRanges, toInr } from "../src/ingest/ibkr.js";
import { loadRates, rateOn, type RateTable } from "../src/ingest/fx.js";
import { mapLimited, toYahooTicker, yahooQuote, type QuoteFetcher } from "../src/ingest/quotes.js";

const PORT = 8787;
const headers = { host: `127.0.0.1:${PORT}`, "content-type": "application/json" };

const CSV = `"Symbol","ISIN","Description","AssetClass","CurrencyPrimary","TradeDate","Buy/Sell","Quantity","TradePrice","IBCommission","TradeID"
"AAPL","US0378331005","APPLE INC","STK","USD","20240301","BUY","10","180","-1","t1"
"AAPL","US0378331005","APPLE INC","STK","USD","20250301","SELL","-4","200","-1","t2"
"AAPL  240621C00200000","","APPLE OPTION","OPT","USD","20240301","BUY","1","5","-1","t3"
"EURUSD","","EUR.USD","CASH","USD","20240301","BUY","1000","1.08","0","t4"
"MSFT","US5949181045","MICROSOFT","STK","USD","20240301","HOLD","1","1","0","t5"
`;

// 2024-03-01 -> 83.0, 2025-02-28 -> 87.0 (a Friday; 2025-03-01 is a Saturday)
const RATES: RateTable = new Map([["USD", [["2024-02-29", 83], ["2025-02-28", 87]]]]);

const LIVE = async () => ({ USD: { rate: 90, date: "2026-12-08" } });

afterEach(() => vi.unstubAllGlobals());

function stubFx(rows: Record<string, { INR: number }> | "fail") {
  vi.stubGlobal("fetch", vi.fn(async () =>
    rows === "fail"
      ? new Response("nope", { status: 500 })
      : new Response(JSON.stringify({ rates: rows }), { status: 200 }),
  ));
}

describe("ibkr parser", () => {
  it("imports stocks only, skips options/cash, rejects bad rows", () => {
    const r = parseIbkrTrades(CSV);
    expect(r.trades).toHaveLength(2);
    expect(r.skipped).toBe(2);
    expect(r.errors).toHaveLength(1);
    expect(r.trades[0]).toMatchObject({ symbol: "AAPL", currency: "USD", date: "2024-03-01", side: "BUY", qty: 10, price: 180, charges: 1, externalId: "ibkr:t1" });
    expect(r.trades[1]).toMatchObject({ side: "SELL", qty: 4 });
  });
  it("explains a missing Symbol column", () => {
    expect(parseIbkrTrades("a,b\n1,2\n").errors[0]).toContain("Symbol");
  });
  it("derives stable ids for identical rows when no trade id", () => {
    const csv = `Symbol,AssetClass,Currency,TradeDate,Buy/Sell,Quantity,TradePrice\nVOO,STK,USD,20240301,BUY,1,400\nVOO,STK,USD,20240301,BUY,1,400\n`;
    const a = parseIbkrTrades(csv).trades;
    const b = parseIbkrTrades(csv).trades;
    expect(a[0]!.externalId).not.toBe(a[1]!.externalId);
    expect(a.map((t) => t.externalId)).toEqual(b.map((t) => t.externalId));
  });
});

describe("ibkr parser: other layouts", () => {
  it("reads an Activity Statement Trades section among other sections", () => {
    const csv = [
      "Statement,Header,Field Name,Field Value",
      "Statement,Data,Title,Activity Statement",
      "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee",
      'Trades,Data,Order,Stocks,USD,AAPL,"2024-03-01, 09:30:00",10,180,185,-1800,-1',
      'Trades,Data,Order,Stocks,USD,AAPL,"2025-03-01, 10:00:00",-4,200,185,800,-1',
      "Trades,SubTotal,,Stocks,USD,AAPL,,6,,,,",
      'Trades,Data,Order,Forex,USD,EUR.USD,"2024-03-01, 09:30:00",1000,1.08,,,0',
      "Trades,Total,,Stocks,USD,,,,,,,",
      "Open Positions,Header,DataDiscriminator,Asset Category,Currency,Symbol,Quantity",
      "Open Positions,Data,Summary,Stocks,USD,AAPL,6",
    ].join("\n");
    const r = parseIbkrTrades(csv);
    expect(r.errors).toEqual([]);
    expect(r.skipped).toBe(1);
    expect(r.trades).toHaveLength(2);
    expect(r.trades[0]).toMatchObject({ symbol: "AAPL", date: "2024-03-01", side: "BUY", qty: 10, price: 180, charges: 1 });
    expect(r.trades[1]).toMatchObject({ date: "2025-03-01", side: "SELL", qty: 4 });
  });

  it("reads a Flex export that has a title row and HEADER/DATA section codes", () => {
    const csv = [
      '"BOF","U1234567","Trades","Flex","1","20240101","20241231"',
      '"BOA","U1234567"',
      '"HEADER","TRNT","Symbol","ISIN","AssetClass","CurrencyPrimary","TradeDate","Buy/Sell","Quantity","TradePrice","IBCommission","TradeID"',
      '"DATA","TRNT","VOO","US9229083632","STK","USD","20240301","BUY","2","400","-1","x1"',
      '"EOA","U1234567"',
      '"EOF","1"',
    ].join("\n");
    const r = parseIbkrTrades(csv);
    expect(r.errors).toEqual([]);
    expect(r.trades).toHaveLength(1);
    expect(r.trades[0]).toMatchObject({ symbol: "VOO", side: "BUY", externalId: "ibkr:x1" });
  });

  it("names the columns it did find when the file is the wrong report", () => {
    const r = parseIbkrTrades("Date,Description,Amount\n2024-01-01,Deposit,100\n");
    expect(r.trades).toHaveLength(0);
    expect(r.errors[0]).toContain("Date | Description | Amount");
  });
});

describe("ibkr parser: real Flex layout", () => {
  const head = [
    '"BOF","U1234567","Tracker","1","20251029","20261029","20261209;050018","100","100"',
    '"BOA","U1234567"',
    '"BOS","TRNT","Trades; trade date basis"',
  ];
  const tail = ['"EOS","TRNT","1","0"', '"EOA","U1234567"', '"EOF"'];
  const cols = (price: string) =>
    `"CurrencyPrimary","AssetClass","Symbol","Description","ISIN","TradeID","TradeDate","Quantity","IBCommission","IBCommissionCurrency","${price}","Buy/Sell"`;
  const row = (price: string) => `"USD","STK","AMD","ADVANCED MICRO DEVICES","US0079031078","1","20260204","0.1","-0.2","USD","${price}","BUY"`;

  it("imports the file and ignores BOS/EOS/EOF marker lines", () => {
    const r = parseIbkrTrades([...head, cols("TradePrice"), row("150.5"), ...tail].join("\n"));
    expect(r.errors).toEqual([]);
    expect(r.trades).toHaveLength(1);
    expect(r.trades[0]).toMatchObject({ symbol: "AMD", qty: 0.1, price: 150.5, charges: 0.2 });
  });

  it("refuses a file that only has OrigTradePrice instead of importing zero prices", () => {
    const r = parseIbkrTrades([...head, cols("OrigTradePrice"), row("0"), ...tail].join("\n"));
    expect(r.trades).toHaveLength(0);
    expect(r.errors[0]).toContain("Trade Price");
  });

  it("rejects a zero trade price", () => {
    const r = parseIbkrTrades([...head, cols("TradePrice"), row("0"), ...tail].join("\n"));
    expect(r.trades).toHaveLength(0);
    expect(r.errors[0]).toContain("zero price");
  });
});

describe("fx", () => {
  it("uses the latest rate on or before the date", () => {
    expect(rateOn(RATES, "USD", "2024-03-01")).toBe(83);
    expect(rateOn(RATES, "USD", "2025-03-01")).toBe(87); // weekend falls back to Friday
    expect(rateOn(RATES, "INR", "2025-03-01")).toBe(1);
  });
  it("throws when there is no earlier rate", () => {
    expect(() => rateOn(RATES, "USD", "2020-01-01")).toThrow();
    expect(() => rateOn(RATES, "GBP", "2024-03-01")).toThrow();
  });
  it("pads the start date and computes per-currency ranges", async () => {
    const trades = parseIbkrTrades(CSV).trades;
    const ranges = currencyRanges(trades);
    expect(ranges.get("USD")).toEqual({ min: "2024-03-01", max: "2025-03-01" });
    const calls: string[] = [];
    await loadRates(ranges, async (c, s, e) => { calls.push(`${c} ${s} ${e}`); return []; });
    expect(calls).toEqual(["USD 2024-02-23 2025-03-01"]);
  });
  it("converts price and commission to INR", () => {
    const t = parseIbkrTrades(CSV).trades[0]!;
    expect(toInr(t, RATES)).toEqual({ price: 180 * 83, charges: 83, fx: 83 });
  });
});

describe("ibkr import api", () => {
  it("converts at trade-date rates, scopes symbols, and dedupes", async () => {
    stubFx({ "2024-02-29": { INR: 83 }, "2025-02-28": { INR: 87 } });
    const app = buildApp(openDb(":memory:"), { port: PORT, rates: LIVE });
    // Same ticker already held on NSE must not merge with the US one.
    await app.inject({ method: "POST", url: "/api/transactions", headers, payload: { symbol: "AAPL", assetClass: "EQUITY", date: "2020-01-01", side: "BUY", qty: 1, price: 1 } });

    const post = () => app.inject({ method: "POST", url: "/api/import/ibkr", headers, payload: { content: CSV } });
    const first = (await post()).json();
    expect(first).toMatchObject({ added: 2, duplicates: 0, skipped: 2, errorCount: 1 });
    expect((await post()).json()).toMatchObject({ added: 0, duplicates: 2 });

    const p = (await app.inject({ method: "GET", url: "/api/portfolio", headers })).json();
    const us = p.holdings.find((h: { assetClass: string }) => h.assetClass === "FOREIGN_EQUITY");
    const nse = p.holdings.find((h: { assetClass: string }) => h.assetClass === "EQUITY");
    expect(p.holdings).toHaveLength(2);
    expect(nse.qty).toBe(1);
    expect(us.qty).toBe(6);
    expect(us.avgCost).toBeCloseTo((10 * 180 * 83 + 83) / 10, 6); // 10 shares + commission
    expect(p.realized).toHaveLength(1);
    // sold 4 @ 200 USD at 87, less 87 commission; cost is 4 of 10 shares at the 83 rate plus 4/10 of the commission
    expect(p.realized[0].gain).toBeCloseTo(4 * 200 * 87 - 87 - (4 * 180 * 83 + 0.4 * 83), 4);
  });

  it("imports nothing when exchange rates cannot be fetched", async () => {
    stubFx("fail");
    const app = buildApp(openDb(":memory:"), { port: PORT, rates: LIVE });
    const res = await app.inject({ method: "POST", url: "/api/import/ibkr", headers, payload: { content: CSV } });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: "Could not get exchange rates. Nothing was imported." });
    const p = (await app.inject({ method: "GET", url: "/api/portfolio", headers })).json();
    expect(p.holdings).toHaveLength(0);
  });

  it("imports nothing when a trade has no rate on or before its date", async () => {
    stubFx({ "2025-02-28": { INR: 87 } }); // nothing for the 2024 trade
    const app = buildApp(openDb(":memory:"), { port: PORT, rates: LIVE });
    const res = await app.inject({ method: "POST", url: "/api/import/ibkr", headers, payload: { content: CSV } });
    expect(res.statusCode).toBe(502);
    const p = (await app.inject({ method: "GET", url: "/api/portfolio", headers })).json();
    expect(p.holdings).toHaveLength(0);
  });
});

describe("usd view", () => {
  const usdCsv = `Symbol,ISIN,AssetClass,CurrencyPrimary,TradeDate,Buy/Sell,Quantity,TradePrice,IBCommission,TradeID
VOO,US9229083632,STK,USD,20240301,BUY,10,400,-1,v1
`;
  const setup = async (rates: () => Promise<Record<string, { rate: number; date: string }>>) => {
    stubFx({ "2024-02-29": { INR: 83 } });
    const db = openDb(":memory:");
    const app = buildApp(db, { port: PORT, rates });
    await app.inject({ method: "POST", url: "/api/import/ibkr", headers, payload: { content: usdCsv } });
    return { app, db };
  };
  const portfolio = async (app: ReturnType<typeof buildApp>) =>
    (await app.inject({ method: "GET", url: "/api/portfolio", headers })).json();

  it("keeps true USD cost independent of today's rate, and values INR at today's rate", async () => {
    const { app } = await setup(async () => ({ USD: { rate: 90, date: "2026-12-08" } }));
    let p = await portfolio(app);
    const id = p.holdings[0].instrumentId;
    await app.inject({ method: "PUT", url: `/api/prices/${id}`, headers, payload: { price: 500 } }); // USD
    p = await portfolio(app);
    const h = p.holdings[0];
    expect(h.currency).toBe("USD");
    expect(h.nativePrice).toBe(500);
    expect(h.price).toBe(500 * 90); // INR at today's rate
    expect(h.value).toBe(10 * 500 * 90);
    expect(h.usd.invested).toBeCloseTo(10 * 400 + 1, 6); // exact USD paid, not derived from today's rate
    expect(h.usd.avgCost).toBeCloseTo(400.1, 6);
    expect(h.usd.value).toBe(5000);
    expect(h.usd.unrealized).toBeCloseTo(5000 - 4001, 6);
    expect(p.usdInr).toEqual({ rate: 90, date: "2026-12-08" });
    // INR cost is still what you paid in rupees (trade-date rate)
    expect(h.invested).toBeCloseTo(10 * 400 * 83 + 83, 4);
  });

  it("still works when the live rate is unavailable", async () => {
    const { app } = await setup(async () => ({}));
    let p = await portfolio(app);
    await app.inject({ method: "PUT", url: `/api/prices/${p.holdings[0].instrumentId}`, headers, payload: { price: 500 } });
    p = await portfolio(app);
    const h = p.holdings[0];
    expect(p.usdInr).toBeNull();
    expect(h.usd.value).toBe(5000); // USD holdings need no rate for USD figures
    expect(h.price).toBe(500 * 83); // INR falls back to the last trade's rate
    expect(h.warnings.join()).toContain("Live USD rate unavailable");
  });

  it("leaves rupee holdings in rupees (no USD figures)", async () => {
    const { app } = await setup(async () => ({ USD: { rate: 90, date: "2026-12-08" } }));
    await app.inject({ method: "POST", url: "/api/transactions", headers, payload: { symbol: "SGB1", assetClass: "SGB", date: "2024-01-05", side: "BUY", qty: 2, price: 9000 } });
    const p = await portfolio(app);
    const h = p.holdings.find((x: { symbol: string }) => x.symbol === "SGB1");
    expect(h.currency).toBe("INR");
    expect(h.usd).toBeNull();
    expect(h.invested).toBe(18000);
  });

  it("flags legacy trades without a stored rate, and a re-upload fixes them", async () => {
    const { app, db } = await setup(async () => ({ USD: { rate: 90, date: "2026-12-08" } }));
    db.exec("UPDATE transactions SET fx = NULL; UPDATE instruments SET currency = 'INR'"); // how pre-USD imports look
    let p = await portfolio(app);
    expect(p.holdings[0].currency).toBe("INR");
    const res = await app.inject({ method: "POST", url: "/api/import/ibkr", headers, payload: { content: usdCsv } });
    expect(res.json()).toMatchObject({ added: 0, duplicates: 1 });
    p = await portfolio(app);
    expect(p.holdings[0].currency).toBe("USD");
    expect(p.holdings[0].usd.invested).toBeCloseTo(4001, 6);
    expect(p.holdings[0].warnings.join()).not.toContain("Exact USD cost");
  });

  it("refuses to mix currencies in one position", async () => {
    const { app } = await setup(async () => ({}));
    const cad = usdCsv.replace("VOO,US9229083632,STK,USD", "VOO,US9229083632,STK,CAD").replace("v1", "v2");
    stubFx({ "2024-02-29": { INR: 60 } });
    const res = await app.inject({ method: "POST", url: "/api/import/ibkr", headers, payload: { content: cad } });
    expect(res.json()).toMatchObject({ added: 0, errorCount: 1 });
  });

  it("adds the new columns to an existing database", () => {
    const dir = mkdtempSync(join(tmpdir(), "pt-"));
    try {
      const path = join(dir, "old.db");
      const old = new DatabaseSync(path);
      old.exec(`CREATE TABLE instruments (id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, symbol TEXT NOT NULL, isin TEXT, name TEXT, asset_class TEXT NOT NULL);
        CREATE TABLE transactions (id INTEGER PRIMARY KEY, instrument_id INTEGER NOT NULL, date TEXT NOT NULL, side TEXT NOT NULL, qty REAL NOT NULL, price REAL NOT NULL, charges REAL NOT NULL DEFAULT 0, source TEXT NOT NULL, external_id TEXT UNIQUE);
        INSERT INTO instruments (key, symbol, asset_class) VALUES ('X', 'X', 'EQUITY');`);
      old.close();
      const db = openDb(path);
      const inst = db.prepare("SELECT currency FROM instruments").get() as { currency: string };
      expect(inst.currency).toBe("INR");
      expect(() => db.prepare("SELECT fx FROM transactions").all()).not.toThrow();
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("live foreign prices", () => {
  const csv = `Symbol,ISIN,AssetClass,CurrencyPrimary,TradeDate,Buy/Sell,Quantity,TradePrice,IBCommission,TradeID
VOO,US9229083632,STK,USD,20240301,BUY,2,400,-1,q1
AMD,US0079031078,STK,USD,20240301,BUY,1,100,-1,q2
BRK B,,STK,USD,20240301,BUY,1,400,-1,q3
`;
  const setup = async (quote: QuoteFetcher) => {
    stubFx({ "2024-02-29": { INR: 83 } });
    const app = buildApp(openDb(":memory:"), { port: PORT, rates: LIVE, quote });
    await app.inject({ method: "POST", url: "/api/import/ibkr", headers, payload: { content: csv } });
    await app.inject({ method: "POST", url: "/api/transactions", headers, payload: { symbol: "SGB1", assetClass: "SGB", date: "2024-01-05", side: "BUY", qty: 1, price: 9000 } });
    return app;
  };
  const sync = async (app: ReturnType<typeof buildApp>) =>
    (await app.inject({ method: "POST", url: "/api/sync/foreign-prices", headers: { host: headers.host } })).json();
  const holdings = async (app: ReturnType<typeof buildApp>) =>
    (await app.inject({ method: "GET", url: "/api/portfolio", headers })).json().holdings as { symbol: string; nativePrice: number | null; priceDate: string | null }[];

  it("prices foreign holdings only, and values them", async () => {
    const asked: string[] = [];
    const app = await setup(async (sym) => { asked.push(sym); return { price: 500, date: "2026-12-08", currency: "USD" }; });
    expect(await sync(app)).toEqual({ updated: 3, failed: [] });
    expect(asked.sort()).toEqual(["AMD", "BRK B", "VOO"]); // never the rupee SGB
    const h = await holdings(app);
    expect(h.find((x) => x.symbol === "VOO")).toMatchObject({ nativePrice: 500, priceDate: "2026-12-08" });
    expect(h.find((x) => x.symbol === "SGB1")!.nativePrice).toBeNull();
  });

  it("keeps the old price and reports symbols whose quote fails", async () => {
    let fail = false;
    const app = await setup(async (sym) => {
      if (fail && sym === "AMD") throw new Error("boom");
      return { price: fail ? 999 : 500, date: "2026-12-08", currency: "USD" };
    });
    await sync(app);
    fail = true;
    const res = await sync(app);
    expect(res).toEqual({ updated: 2, failed: ["AMD"] });
    const h = await holdings(app);
    expect(h.find((x) => x.symbol === "AMD")!.nativePrice).toBe(500); // unchanged, not zeroed
    expect(h.find((x) => x.symbol === "VOO")!.nativePrice).toBe(999);
  });

  it("rejects a quote in the wrong currency instead of misreading it as USD", async () => {
    const app = await setup(async () => ({ price: 500, date: "2026-12-08", currency: "GBp" }));
    const res = await sync(app);
    expect(res.updated).toBe(0);
    expect(res.failed).toHaveLength(3);
    expect((await holdings(app)).every((x) => x.nativePrice === null)).toBe(true);
  });
});

describe("quote helpers", () => {
  it("maps tickers safely", () => {
    expect(toYahooTicker("voo")).toBe("VOO");
    expect(toYahooTicker("BRK B")).toBe("BRK-B");
    expect(toYahooTicker("../etc")).toBeNull();
    expect(toYahooTicker("A?x=1")).toBeNull();
    expect(toYahooTicker("")).toBeNull();
  });
  it("parses a Yahoo chart response and rejects bad ones", async () => {
    const ok = { chart: { result: [{ meta: { regularMarketPrice: 665.88, regularMarketTime: 1796763600, currency: "USD" } }] } };
    stubFx({});
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(ok), { status: 200 })));
    expect(await yahooQuote("VOO")).toEqual({ price: 665.88, date: "2026-12-08", currency: "USD" });
    for (const bad of [{ chart: { result: null } }, { chart: { result: [{ meta: { regularMarketPrice: 0, regularMarketTime: 1, currency: "USD" } }] } }, {}]) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(bad), { status: 200 })));
      await expect(yahooQuote("VOO")).rejects.toThrow();
    }
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 429 })));
    await expect(yahooQuote("VOO")).rejects.toThrow();
    await expect(yahooQuote("../x")).rejects.toThrow();
  });
  it("limits concurrency and captures failures", async () => {
    let live = 0, peak = 0;
    const res = await mapLimited([1, 2, 3, 4, 5, 6], 2, async (n) => {
      live++; peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, 5));
      live--;
      if (n === 3) throw new Error("x");
      return n;
    });
    expect(peak).toBeLessThanOrEqual(2);
    expect(res.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "rejected", "fulfilled", "fulfilled", "fulfilled"]);
  });
});
