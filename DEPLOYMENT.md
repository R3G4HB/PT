# Portfolio Tracker v1.6.2 — Deployment checklist

Target: Vercel (frontend) + Render (API) + Supabase PostgreSQL + Supabase Auth.

## 1. Supabase

1. Create a Supabase project.
2. In Authentication → Users, create your email/password user and confirm it.
3. Copy the user's UUID.
4. Copy Project URL and anon/public key from Project Settings → API.
5. Copy the Session Pooler connection string from Project Settings → Database → Connect. Use this as `DATABASE_URL`; URL-encode special characters in the password.
6. In Authentication → URL Configuration, set the Site URL to the Vercel URL after deployment and add it to Redirect URLs.

The API creates its PostgreSQL schema on first boot.

## 2. Render API

1. Push the project to a private GitHub repository.
2. In Render, select New → Blueprint and import the repository. It reads `render.yaml`.
3. Set these environment variables:
   - `DATABASE_URL`: Supabase Session Pooler URL.
   - `SUPABASE_URL`: Supabase Project URL.
   - `SUPABASE_ANON_KEY`: Supabase anon/public key (never the service-role key).
   - `SUPABASE_ALLOWED_USER_ID`: UUID copied from Supabase Auth Users.
   - `WEB_ORIGIN`: exact Vercel production origin, without a trailing slash.
   - `KITE_API_KEY`, `KITE_API_SECRET`: optional; only needed for Zerodha live sync.
4. Deploy and check `https://YOUR-API.onrender.com/api/health`. Expected response: `{"ok":true}`.

## 3. Vercel frontend

1. Import the same GitHub repository into Vercel.
2. Keep Root Directory set to `.` (repository root).
3. Set:
   - `VITE_API_BASE_URL`: `https://YOUR-API.onrender.com` (no trailing slash).
   - `VITE_SUPABASE_URL`: Supabase Project URL.
   - `VITE_SUPABASE_ANON_KEY`: Supabase anon/public key.

   **Google sign-in setup (required):** In Supabase, open Authentication → Sign In / Providers → Google and enable Google. Add the Google OAuth Client ID and Client Secret from Google Cloud Console. In Authentication → URL Configuration, add your Vercel production URL (for example `https://your-project.vercel.app`) to the Redirect URLs allow list. In Google Cloud Console, add Supabase's callback URL shown in the Google provider settings as an Authorized redirect URI. The app then signs in using the Google account and returns to the Vercel site.
4. Deploy. Sign in with the account created in Supabase.

If environment variables change, redeploy the Vercel frontend.

## 4. Zerodha (optional)

Set the Kite developer-app redirect URL to:

`https://YOUR-API.onrender.com/api/kite/callback`

Set `KITE_API_KEY` and `KITE_API_SECRET` in Render. Kite sessions are memory-only and expire daily; Render restarts/free-tier sleep require logging in again.

## 5. Migrate an existing v1.5 SQLite database

1. Keep an untouched backup of the original `.db` file.
2. Deploy the Render API once so it creates the PostgreSQL tables.
3. On a machine with Node.js 24+, install dependencies with `npm install`.
4. Set `DATABASE_URL` in your terminal to the same Supabase Session Pooler URL.
5. Run `npm run migrate:sqlite -- /absolute/path/to/portfolio.db`.
6. Verify row counts and portfolio totals in the hosted app before using it as the source of truth.

The migration copies instruments, transactions, corporate actions, prices, RSU vests and broker holdings, preserving IDs. Keep the original SQLite file until the migration is verified.

## 6. Backup

Use the **Backup** button in the app to download `portfolio-backup.json`. Keep it in a secure location. Supabase free-tier projects may not include automatic backups.

## Important plan limitations

- Render Free services can sleep after inactivity; the first API request may take time to wake.
- Supabase Free projects may pause after a period of inactivity and do not provide the same backup/availability guarantees as paid plans.
- This deployment is intentionally single-user: the API accepts only the UUID in `SUPABASE_ALLOWED_USER_ID`. It is not a multi-user SaaS.
- Tax calculations retain the limitations documented in README; they are estimates, not filing advice.
