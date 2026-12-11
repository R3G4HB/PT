import Fastify from "fastify";
import { resolve } from "node:path";
import { openDb, openPostgresDb } from "./db.js";
import { buildApp } from "./build-app.js";

const port = Number(process.env.PORT ?? 3000);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid PORT");
const autoRefreshMinutes = Number(process.env.AUTO_REFRESH_MINUTES ?? 30);
if (!Number.isInteger(autoRefreshMinutes) || autoRefreshMinutes < 0 || autoRefreshMinutes > 1440 || (autoRefreshMinutes > 0 && autoRefreshMinutes < 5)) {
  throw new Error("AUTO_REFRESH_MINUTES must be 0 (off) or between 5 and 1440");
}
const driver = process.env.DB_DRIVER ?? "postgres";
if (driver !== "postgres" && driver !== "sqlite") throw new Error("DB_DRIVER must be postgres or sqlite");
if (!process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY || !process.env.SUPABASE_ALLOWED_USER_ID) {
  throw new Error("SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_ALLOWED_USER_ID are required");
}
const db = driver === "sqlite"
  ? openDb(resolve(process.env.DB_PATH ?? "data/portfolio.db"))
  : openPostgresDb(process.env.DATABASE_URL ?? "");
const app = buildApp(db, { port, autoRefreshMinutes });
await app.listen({ host: driver === "sqlite" ? "127.0.0.1" : "0.0.0.0", port });
