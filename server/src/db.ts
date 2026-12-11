
export function openPostgresDb(connectionString: string): PgDb {
  if (!connectionString) throw new Error("DATABASE_URL is required");

  // Remove URL SSL parameters because they override the
  // explicit SSL configuration in postgres-worker.mjs.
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
      ? new TextDecoder().decode(new Uint8Array(readyBuffer, 8, n))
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
        new TextDecoder().decode(new Uint8Array(sab, 8, len))
      ) as {
        rows?: Row[];
        rowCount?: number;
        lastInsertRowid?: number | null;
        error?: string;
        code?: string;
      };

      if (result.error) {
        const err = new Error(result.error) as Error & { code?: string };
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
