# Portfolio Tracker v1.6.2 — Vercel + Supabase deployment

Target architecture: **Vercel frontend + Vercel Fastify API + Supabase PostgreSQL + Supabase Auth**. Render is not used. The API remains the existing Fastify/Node.js application; Vercel hosts it as a Node.js Function.

## 1. Supabase setup

1. Open your existing Supabase project.
2. In **Authentication → Users**, use the Google-authenticated user already configured for this app. Copy that user's UUID.
3. In **Project Settings → API**, copy the Project URL and anon/publishable key used by the frontend.
4. In **Connect → Transaction pooler**, copy the PostgreSQL connection string. Use this for the serverless Vercel API. Replace the password placeholder and URL-encode special characters in the password. Do not use the service-role key in the browser.
5. Your six Portfolio Tracker tables should already exist in `public`: `instruments`, `transactions`, `corporate_actions`, `prices`, `rsu_vests`, and `broker_holdings`. The API also runs idempotent `CREATE TABLE IF NOT EXISTS` statements on startup.

## 2. Deploy the API as a separate Vercel project

The API and frontend are two Vercel projects connected to the same GitHub repository. This preserves the existing API routes without rewriting them as Edge Functions.

1. In Vercel, choose **Add New → Project** and import the Portfolio Tracker GitHub repository.
2. Set **Root Directory** to `server` and enable inclusion of files outside the root directory only if Vercel prompts for it (the API code and worker are inside `server`).
3. Vercel should detect the Fastify app from `src/index.ts`. Keep the Node.js runtime; use Node.js 24. The included `server/vercel.json` sets the function timeout and includes the PostgreSQL worker file.
4. Add these Environment Variables for Production:
   - `DB_DRIVER` = `postgres`
   - `DATABASE_URL` = Supabase Transaction Pooler connection string
   - `SUPABASE_URL` = Supabase Project URL
   - `SUPABASE_ANON_KEY` = Supabase anon/publishable key
   - `SUPABASE_ALLOWED_USER_ID` = UUID of your Google-authenticated Supabase user
   - `WEB_ORIGIN` = exact frontend production URL, e.g. `https://your-portfolio.vercel.app` (no trailing slash)
   - `AUTO_REFRESH_MINUTES` = `0` (serverless functions should not rely on in-memory timers; use the app's **Update prices** button)
   - `KITE_API_KEY` and `KITE_API_SECRET` = optional; see the Zerodha limitation below
5. Deploy. Your API URL will look like `https://your-api-project.vercel.app`.
6. Test `https://YOUR-API-PROJECT.vercel.app/api/health`. It should return `{"ok":true}`. Other `/api` routes require a valid Supabase bearer token.

## 3. Configure the existing frontend Vercel project

In the existing frontend Vercel project, keep Root Directory set to the repository root (`.`) and retain the root `vercel.json` Vite build configuration. Set these environment variables:

- `VITE_API_BASE_URL` = `https://YOUR-API-PROJECT.vercel.app` (no trailing slash)
- `VITE_SUPABASE_URL` = Supabase Project URL
- `VITE_SUPABASE_ANON_KEY` = Supabase anon/publishable key

Redeploy the frontend after changing the variables. The frontend calls the Vercel API project directly; CORS is restricted by `WEB_ORIGIN`.

## 4. Supabase Auth URL settings

In Supabase **Authentication → URL Configuration**:
- Set **Site URL** to the frontend production URL.
- Add the frontend production URL to **Redirect URLs**.
- Add preview URLs only if you intend to use them.

## 5. Zerodha / Kite note

The current Kite integration keeps its one-time login state and daily access token in process memory. Vercel Functions can run on different instances and may be recycled, so the Kite callback and a later sync are not guaranteed to reach the same instance. Do not rely on hosted Kite login/sync in this deployment until session state is moved to durable storage. CSV/IBKR imports and the rest of the portfolio API are unaffected.

## 6. Serverless behaviour

- Automatic in-process price refresh is disabled with `AUTO_REFRESH_MINUTES=0`; use **Update prices** when you want to refresh quotes and NAVs.
- The sync status shown by the API is in-memory and may reset between function instances. The database prices themselves remain persistent in Supabase.
- The API uses a single PostgreSQL worker connection per warm function instance. The application is designed for a personal, low-concurrency portfolio tracker, not a high-traffic multi-user service.
- Vercel Hobby Functions have request-duration and payload limits. Large imports should be split into smaller files if they exceed the platform request limit.

## 7. Backup

Use the app's **Backup** button to download `portfolio-backup.json` and keep it somewhere secure. Do not commit backups, `.env` files, database passwords, or API secrets to GitHub.
