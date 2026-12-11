
import { parentPort, workerData } from 'node:worker_threads';
import pg from 'pg';

const { Client } = pg;
const { connectionString, readyBuffer } = workerData;

const ready = new Int32Array(readyBuffer);
let client;

const write = (sab, payload) => {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const ints = new Int32Array(sab, 0, 2);

  if (bytes.length > sab.byteLength - 8) {
    const err = new TextEncoder().encode(
      JSON.stringify({ error: 'Database response too large' })
    );
    new Uint8Array(sab, 8).set(err);
    Atomics.store(ints, 1, err.length);
  } else {
    new Uint8Array(sab, 8).set(bytes);
    Atomics.store(ints, 1, bytes.length);
  }

  Atomics.store(ints, 0, 1);
  Atomics.notify(ints, 0);
};

try {
  client = new Client({
    connectionString,
    ssl:
      process.env.PGSSLMODE === 'disable'
        ? false
        : { rejectUnauthorized: false },
    connectionTimeoutMillis: 15000,
    statement_timeout: 30000
  });

  await client.connect();

  Atomics.store(ready, 0, 1);
  Atomics.notify(ready, 0);
} catch (e) {
  const msg = new TextEncoder().encode(
    String(e?.message ?? e)
  );

  new Uint8Array(readyBuffer, 8).set(msg);
  Atomics.store(ready, 1, msg.length);
  Atomics.store(ready, 0, -1);
  Atomics.notify(ready, 0);
}

function pgSql(input) {
  let sql = input.replace(/\?/g, () => `$${++pgSql.n}`);
  pgSql.n = 0;

  sql = sql.replace(
    /^\s*INSERT\s+OR\s+IGNORE\s+INTO/i,
    'INSERT INTO'
  );

  if (
    /^\s*INSERT\s+OR\s+IGNORE\s+INTO/i.test(input) &&
    !/ON CONFLICT/i.test(sql)
  ) {
    sql += ' ON CONFLICT DO NOTHING';
  }

  const match = /^\s*INSERT\s+INTO\s+(instruments|transactions|corporate_actions|rsu_vests)\b/i.exec(sql);

  if (match && !/\bRETURNING\b/i.test(sql)) {
    sql += ' RETURNING id';
  }

  return sql;
}

pgSql.n = 0;

parentPort.on('message', async ({ sql, params, sab }) => {
  try {
    const statement = pgSql(sql);

    const result = params?.length
      ? await client.query(statement, params)
      : await client.query(statement);

    const rows = (result.rows ?? []).map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([k, v]) =>
          (k === 'id' || k.endsWith('_id')) &&
          typeof v === 'string' &&
          /^\d+$/.test(v)
            ? [k, Number(v)]
            : [k, v]
        )
      )
    );

    write(sab, {
      rows,
      rowCount: result.rowCount ?? 0,
      lastInsertRowid: rows?.[0]?.id ?? null
    });
  } catch (e) {
    write(sab, {
      error: String(e?.message ?? e),
      code: e?.code
    });
  }
});
