import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { resolve } from 'node:path';
const { Client } = pg;
const file = process.argv[2];
if (!file) throw new Error('Usage: npm run migrate:sqlite -- /path/to/portfolio.db');
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL before running migration');
const sqlite = new DatabaseSync(resolve(file), { readOnly: true });
const client = new Client({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const tables = ['instruments','transactions','corporate_actions','prices','rsu_vests','broker_holdings'];
await client.connect();
try {
  await client.query('BEGIN');
  for (const table of tables) {
    const rows = sqlite.prepare(`SELECT * FROM ${table}`).all();
    if (!rows.length) { console.log(`${table}: 0 rows`); continue; }
    const cols = Object.keys(rows[0]);
    for (const row of rows) {
      const vals = cols.map((c) => row[c]);
      const params = vals.map((_, i) => `$${i+1}`).join(',');
      await client.query(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${params}) ON CONFLICT DO NOTHING`, vals);
    }
    console.log(`${table}: ${rows.length} rows copied`);
  }
  for (const table of ['instruments','transactions','corporate_actions','rsu_vests']) {
    await client.query(`SELECT setval(pg_get_serial_sequence('${table}','id'), COALESCE((SELECT MAX(id) FROM ${table}), 1), true)`);
  }
  await client.query('COMMIT');
  console.log('Migration completed. Verify row counts and portfolio totals before using v1.6.0.');
} catch (e) {
  await client.query('ROLLBACK');
  throw e;
} finally {
  await client.end(); sqlite.close();
}
