import { describe, expect, it } from "vitest";
import { fyOf, normalizeDate, addMonths } from "../src/domain/fy.js";
import { xirr } from "../src/domain/xirr.js";
import { runFifo } from "../src/domain/fifo.js";
import { summarizeByFy } from "../src/domain/tax.js";
import type { Txn } from "../src/domain/types.js";

const t = (id: number, date: string, side: "BUY" | "SELL", qty: number, price: number, charges = 0): Txn => ({
  id, instrumentId: 1, date, side, qty, price, charges,
});

describe("financial year", () => {
  it("maps Apr-Mar", () => {
    expect(fyOf("2024-03-31")).toBe("2023-24");
    expect(fyOf("2024-04-01")).toBe("2024-25");
    expect(fyOf("2099-12-31")).toBe("2099-00");
  });
  it("normalizes dates and rejects invalid ones", () => {
    expect(normalizeDate("05-04-2024")).toBe("2024-04-05");
    expect(normalizeDate("2024-04-05")).toBe("2024-04-05");
    expect(normalizeDate("31/02/2024")).toBeNull();
    expect(normalizeDate("garbage")).toBeNull();
  });
  it("adds months", () => {
    expect(addMonths("2024-01-15", 12)).toBe("2025-01-15");
  });
});

describe("xirr", () => {
  it("matches a simple one-year 10% return", () => {
    const r = xirr([{ date: "2023-01-01", amount: -1000 }, { date: "2024-01-01", amount: 1100 }]);
    expect(r).not.toBeNull();
    expect(r!).toBeCloseTo(0.1, 3);
  });
  it("returns null without both signs", () => {
    expect(xirr([{ date: "2023-01-01", amount: -1000 }])).toBeNull();
    expect(xirr([{ date: "2023-01-01", amount: -1 }, { date: "2023-06-01", amount: -2 }])).toBeNull();
  });
  it("handles a negative return", () => {
    const r = xirr([{ date: "2023-01-01", amount: -1000 }, { date: "2024-01-01", amount: 900 }]);
    expect(r!).toBeCloseTo(-0.1, 3);
  });
});

describe("fifo", () => {
  it("matches oldest lots first and classifies terms", () => {
    const res = runFifo(
      [
        t(1, "2022-01-10", "BUY", 10, 100),
        t(2, "2023-06-01", "BUY", 10, 200),
        t(3, "2023-09-01", "SELL", 15, 300),
      ],
      [],
      "EQUITY",
    );
    expect(res.errors).toEqual([]);
    expect(res.realized).toHaveLength(2);
    expect(res.realized[0]).toMatchObject({ qty: 10, gain: 2000, term: "LT" });
    expect(res.realized[1]).toMatchObject({ qty: 5, gain: 500, term: "ST" });
    expect(res.lots).toHaveLength(1);
    expect(res.lots[0]!.qty).toBe(5);
  });
  it("adjusts lots for a split", () => {
    const res = runFifo(
      [t(1, "2023-01-01", "BUY", 10, 1000), t(2, "2023-08-01", "SELL", 20, 600)],
      [{ instrumentId: 1, date: "2023-05-01", factor: 5 }],
      "EQUITY",
    );
    expect(res.errors).toEqual([]);
    expect(res.realized[0]!.qty).toBe(20);
    expect(res.realized[0]!.gain).toBeCloseTo(20 * 600 - (20 / 50) * 10000, 6);
    expect(res.lots).toHaveLength(1);
    expect(res.lots[0]!.qty).toBe(30);
  });
  it("reports oversold units", () => {
    const res = runFifo([t(1, "2023-01-01", "BUY", 1, 10), t(2, "2023-02-01", "SELL", 3, 10)], [], "EQUITY");
    expect(res.errors).toHaveLength(1);
  });
  it("includes charges in cost and proceeds", () => {
    const res = runFifo([t(1, "2023-01-01", "BUY", 10, 100, 10), t(2, "2023-02-01", "SELL", 10, 110, 10)], [], "EQUITY");
    expect(res.realized[0]!.gain).toBeCloseTo(1090 - 1010, 6);
  });
});

describe("tax summary", () => {
  it("applies the LTCG exemption and post-July-2024 rates", () => {
    const rows = [
      { instrumentId: 1, sellTxnId: 1, buyDate: "2020-01-01", sellDate: "2024-12-01", qty: 1, cost: 0, proceeds: 325000, gain: 325000, term: "LT" as const, fy: "2024-25" },
      { instrumentId: 1, sellTxnId: 2, buyDate: "2024-08-01", sellDate: "2024-12-01", qty: 1, cost: 0, proceeds: 50000, gain: 50000, term: "ST" as const, fy: "2024-25" },
    ];
    const [s] = summarizeByFy(rows, () => "EQUITY");
    // LT: (325000 - 125000) * 12.5% = 25000; ST: 50000 * 20% = 10000
    expect(s!.estimatedEquityTax).toBe(35000);
    expect(s!.ltcgExemptionUsed).toBe(125000);
  });
  it("sets off short-term loss against long-term gain", () => {
    const rows = [
      { instrumentId: 1, sellTxnId: 1, buyDate: "2020-01-01", sellDate: "2024-12-01", qty: 1, cost: 0, proceeds: 0, gain: 300000, term: "LT" as const, fy: "2024-25" },
      { instrumentId: 1, sellTxnId: 2, buyDate: "2024-08-01", sellDate: "2024-12-01", qty: 1, cost: 0, proceeds: 0, gain: -100000, term: "ST" as const, fy: "2024-25" },
    ];
    const [s] = summarizeByFy(rows, () => "EQUITY");
    // LT after set-off 200000; minus 125000 exemption => 75000 * 12.5% = 9375
    expect(s!.estimatedEquityTax).toBe(9375);
  });
});
