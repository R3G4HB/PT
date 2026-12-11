import type { Database } from "./db.js";
import { run } from "./db.js";

/** Unconditional write: manual entry, or a broker's own last price. */
export function setPrice(db: Database, instrumentId: number, price: number, date: string, source: string): void {
  run(
    db,
    `INSERT INTO prices (instrument_id, price, date, source) VALUES (?, ?, ?, ?)
     ON CONFLICT(instrument_id) DO UPDATE SET price = excluded.price, date = excluded.date, source = excluded.source`,
    instrumentId, price, date, source,
  );
}

/** For automatic refreshes: a quote older than the stored price never replaces it. */
export function setPriceIfNotOlder(db: Database, instrumentId: number, price: number, date: string, source: string): void {
  run(
    db,
    `INSERT INTO prices (instrument_id, price, date, source) VALUES (?, ?, ?, ?)
     ON CONFLICT(instrument_id) DO UPDATE SET price = excluded.price, date = excluded.date, source = excluded.source
     WHERE excluded.date >= prices.date`,
    instrumentId, price, date, source,
  );
}
