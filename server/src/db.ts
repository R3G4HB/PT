import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { Worker } from "node:worker_threads";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS instruments (
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  symbol TEXT NOT NULL,
  isin TEXT,
  name TEXT,
  asset_class TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR'
);

CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY,
  instrument_id INTEGER NOT NULL REFERENCES instruments(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY','SELL','DIVIDEND')),
  qty REAL NOT NULL CHECK (qty > 0),
  price REAL NOT NULL CHECK (price >= 0),
  charges REAL NOT NULL DEFAULT 0 CHECK (charges >= 0),
  source TEXT NOT NULL,
  external_id TEXT UNIQUE,
  fx REAL
);

CREATE INDEX IF NOT EXISTS idx_txn_instrument
ON transactions(instrument_id, date);

CREATE TABLE IF NOT EXISTS corporate_actions (
  id INTEGER PRIMARY KEY,
  instrument_id INTEGER NOT NULL REFERENCES instruments(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  factor REAL NOT NULL CHECK (factor > 0),
  note TEXT
);

CREATE TABLE IF NOT EXISTS prices (
  instrument_id INTEGER PRIMARY KEY REFERENCES instruments(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  price REAL NOT NULL,
  source TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rsu_vests (
  id INTEGER PRIMARY KEY,
  instrument_id INTEGER NOT NULL REFERENCES instruments(id) ON DELETE CASCADE,
  grant_label TEXT NOT NULL,
  vest_date TEXT NOT NULL,
  units REAL NOT NULL CHECK (units > 0)
);

CREATE INDEX IF NOT EXISTS idx_rsu_instrument
ON rsu_vests(instrument_id, grant_label, vest_date);

CREATE TABLE IF NOT EXISTS broker_holdings (
  instrument_id INTEGER PRIMARY KEY REFERENCES instruments(id) ON DELETE CASCADE,
  qty REAL NOT NULL,
  avg_price REAL NOT NULL,
  updated_at TEXT NOT NULL
);
`;

export function openDb(path: string): DatabaseSync {
  if (path !== ":memory:") {
    mkdirSync(dirname(path), {
      recursive: true,
      mode: 0o700
    });
  }

  const db = new DatabaseSync(path);

  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(SCHEMA);

  addColumnIfMissing(
    db,
    "instruments",
    "currency",
    "TEXT NOT NULL DEFAULT 'INR'"
  );

  addColumnIfMissing(db, "transactions", "fx", "REAL");
  addColumnIfMissing(db, "rsu_vests", "fmv", "REAL");

  addColumnIfMissing(
    db,
    "rsu_vests",
    "withheld",
    "REAL NOT NULL DEFAULT 0"
  );

  return db;
}

/** Table, column and DDL are code constants, never user input. */
function addColumnIfMissing(
  db: DatabaseSync,
  table: string,
  column: string,
  ddl: string
): void {
  const cols = db
    .prepare(`PRAGMA table_info(${table})`)
    .all() as { name: string }[];

  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }
}

export type Row = Record<string, unknown>;

export interface PgDb {
  readonly kind: "postgres";
  query(
    sql: string,
    params: (string | number | null)[]
  ): {
    rows: Row[];
    changes: number;
    lastInsertRowid: number | null;
  };
}

export type Database = DatabaseSync | PgDb;

/**
 * Synchronous compatibility bridge around one PostgreSQL worker connection.
 * Network I/O happens on a dedicated worker thread.
 */
export function openPostgresDb(connectionString: string): PgDb {
  if (!connectionString) {
    throw new Error("DATABASE_URL is required");
  }

  // Remove URL SSL parameters that can override the explicit
  // SSL configuration in postgres-worker.mjs.
  const parsedUrl = new URL(connectionString);

  for (const param of [
    "sslmode",
    "sslrootcert",
    "sslcert",
    "sslkey",
    "ssl",
    "uselibpqcompat"
  ]) {
    parsedUrl.searchParams.delete(param);
  }

  const cleanConnectionString = parsedUrl.toString();

  const readyBuffer = new SharedArrayBuffer(1024 * 1024);
  const ready = new Int32Array(readyBuffer, 0, 2);

  const worker = new Worker(
    new URL("./postgres-worker.mjs", import.meta.url),
    {
      workerData: {
        connectionString: cleanConnectionString,
        readyBuffer
      }
    }
  );

  const readyWait = Atomics.wait(ready, 0, 0, 20000);

  if (readyWait === "timed-out" || Atomics.load(ready, 0) !== 1) {
    const n = Atomics.load(ready, 1);

    const msg = n
      ? new TextDecoder().decode(
          new Uint8Array(readyBuffer, 8, n)
        )
      : "PostgreSQL connection timed out";

    void worker.terminate();
    throw new Error(msg);
  }

  worker.unref();

  const db: PgDb = {
    kind: "postgres",

    query(sql, params) {
      const sab = new SharedArrayBuffer(8 * 1024 * 1024);
      const ints = new Int32Array(sab, 0, 2);

      worker.postMessage({ sql, params, sab });

      const wait = Atomics.wait(ints, 0, 0, 35000);

      if (wait === "timed-out") {
        throw new Error("PostgreSQL query timed out");
      }

      const len = Atomics.load(ints, 1);

      const result = JSON.parse(
        new TextDecoder().decode(
          new Uint8Array(sab, 8, len)
        )
      ) as {
        rows?: Row[];
        rowCount?: number;
        lastInsertRowid?: number | null;
        error?: string;
        code?: string;
      };

      if (result.error) {
        const err = new Error(result.error) as Error & {
          code?: string;
        };

        err.code = result.code;
        throw err;
      }

      return {
        rows: result.rows ?? [],
        changes: result.rowCount ?? 0,
        lastInsertRowid: result.lastInsertRowid ?? null
      };
    }
  };

  // Create/update PostgreSQL schema.
  db.query(`
    CREATE TABLE IF NOT EXISTS instruments (
      id BIGSERIAL PRIMARY KEY,
      key TEXT NOT NULL UNIQUE,
      symbol TEXT NOT NULL,
      isin TEXT,
      name TEXT,
      asset_class TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'INR'
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id BIGSERIAL PRIMARY KEY,
      instrument_id BIGINT NOT NULL REFERENCES instruments(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      side TEXT NOT NULL CHECK (side IN ('BUY','SELL','DIVIDEND')),
      qty DOUBLE PRECISION NOT NULL CHECK (qty > 0),
      price DOUBLE PRECISION NOT NULL CHECK (price >= 0),
      charges DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (charges >= 0),
      source TEXT NOT NULL,
      external_id TEXT UNIQUE,
      fx DOUBLE PRECISION
    );

    CREATE INDEX IF NOT EXISTS idx_txn_instrument
      ON transactions(instrument_id, date);

    CREATE TABLE IF NOT EXISTS corporate_actions (
      id BIGSERIAL PRIMARY KEY,
      instrument_id BIGINT NOT NULL REFERENCES instruments(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      factor DOUBLE PRECISION NOT NULL CHECK (factor > 0),
      note TEXT
    );

    CREATE TABLE IF NOT EXISTS prices (
      instrument_id BIGINT PRIMARY KEY REFERENCES instruments(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      price DOUBLE PRECISION NOT NULL,
      source TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS rsu_vests (
      id BIGSERIAL PRIMARY KEY,
      instrument_id BIGINT NOT NULL REFERENCES instruments(id) ON DELETE CASCADE,
      grant_label TEXT NOT NULL,
      vest_date TEXT NOT NULL,
      units DOUBLE PRECISION NOT NULL CHECK (units > 0),
      fmv DOUBLE PRECISION,
      withheld DOUBLE PRECISION NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_rsu_instrument
      ON rsu_vests(instrument_id, grant_label, vest_date);

    CREATE TABLE IF NOT EXISTS broker_holdings (
      instrument_id BIGINT PRIMARY KEY REFERENCES instruments(id) ON DELETE CASCADE,
      qty DOUBLE PRECISION NOT NULL,
      avg_price DOUBLE PRECISION NOT NULL,
      updated_at TEXT NOT NULL
    );

    ALTER TABLE instruments
      ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'INR';

    ALTER TABLE transactions
      ADD COLUMN IF NOT EXISTS fx DOUBLE PRECISION;

    ALTER TABLE rsu_vests
      ADD COLUMN IF NOT EXISTS fmv DOUBLE PRECISION;

    ALTER TABLE rsu_vests
      ADD COLUMN IF NOT EXISTS withheld DOUBLE PRECISION NOT NULL DEFAULT 0;
  `, []);

  return db;
}

export function all(
  db: Database,
  sql: string,
  ...params: (string | number | null)[]
): Row[] {
  return "kind" in db
    ? db.query(sql, params).rows
    : db.prepare(sql).all(...params) as unknown as Row[];
}

export function one(
  db: Database,
  sql: string,
  ...params: (string | number | null)[]
): Row | undefined {
  return "kind" in db
    ? db.query(sql, params).rows[0]
    : db.prepare(sql).get(...params) as unknown as Row | undefined;
}

export function run(
  db: Database,
  sql: string,
  ...params: (string | number | null)[]
) {
  return "kind" in db
    ? db.query(sql, params)
    : db.prepare(sql).run(...params);
}

export function tx<T>(db: Database, fn: () => T): T {
  if ("kind" in db) {
    db.query("BEGIN", []);
  } else {
    db.exec("BEGIN");
  }

  try {
    const out = fn();

    if ("kind" in db) {
      db.query("COMMIT", []);
    } else {
      db.exec("COMMIT");
    }

    return out;
  } catch (e) {
    if ("kind" in db) {
      db.query("ROLLBACK", []);
    } else {
      db.exec("ROLLBACK");
    }

    throw e;
  }
}
