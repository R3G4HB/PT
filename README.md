# Portfolio Tracker v1.6.2 (Zerodha, India)

A personal portfolio tracker for Indian and US investments. v1.6.2 adds a hosted deployment path using **Vercel + Render + Supabase PostgreSQL + Supabase Auth**, while retaining the existing portfolio UI, FIFO/XIRR/tax domain, Zerodha and IBKR imports, ESPP/RSU tracking, AMFI and quote synchronization.

## v1.6.2 architecture

- **Frontend:** React + Vite, hosted on Vercel.
- **API:** Fastify + Node.js, hosted on Render.
- **Database:** Supabase PostgreSQL. A single dedicated worker connection preserves the synchronous data-access contract of the v1.5 domain layer; this is intended for a low-concurrency personal application.
- **Authentication:** Supabase email/password authentication. The backend verifies the Supabase user on every protected API request and permits only the configured `SUPABASE_ALLOWED_USER_ID`.
- **Privacy:** the PostgreSQL connection string and Kite secrets remain server-side. The browser receives only the Supabase anon key and the user's access token.

The backend uses a single allowed user ID. This is deliberately a single-user deployment, not a multi-user SaaS. Do not remove the allow-list check or expose the database connection string.

## Deploy on Vercel + Render

### A. Create Supabase project and user

1. Create a Supabase project at https://supabase.com/dashboard.
2. In **Authentication → Users**, create your own email/password user. Confirm the email if confirmation is enabled.
3. Copy that user's UUID. This becomes `SUPABASE_ALLOWED_USER_ID` in Render.
4. In **Project Settings → API**, copy the Project URL and anon/public key.
5. In **Project Settings → Database → Connect**, choose the **Session pooler** connection string. Use the pooler host and port shown by Supabase. URL-encode special characters in the database password. This becomes `DATABASE_URL` in Render.
6. Do not use the Supabase `service_role` key in the browser. This app uses the anon key for identity verification and a private database connection on the server.

The backend creates its PostgreSQL tables and indexes automatically on first start.

### B. Deploy the API to Render

1. Push this project to a **private GitHub repository**. Do not commit `.env` files, database dumps or API secrets.
2. In Render, choose **New → Blueprint** and connect the repository. Render reads `render.yaml` and creates `portfolio-tracker-api`.
3. In the Render service's Environment page, set:
   - `DATABASE_URL` = Supabase Session Pooler connection string.
   - `SUPABASE_URL` = Supabase Project URL.
   - `SUPABASE_ANON_KEY` = Supabase anon/public key.
   - `SUPABASE_ALLOWED_USER_ID` = UUID of your user created in step A.
   - `WEB_ORIGIN` = your final Vercel URL, e.g. `https://portfolio-tracker-yourname.vercel.app` (no trailing slash).
   - `KITE_API_KEY` and `KITE_API_SECRET` = optional; required only for live Zerodha login/sync.
4. Deploy. Confirm `https://YOUR-API.onrender.com/api/health` returns `{"ok":true}`.

Render's free service can sleep after inactivity; the first request after sleep may be slow. The Supabase database remains separate from Render's ephemeral filesystem.

### C. Deploy the frontend to Vercel

1. In Vercel, choose **Add New → Project** and import the same GitHub repository.
2. Keep the project root directory at the repository root. The included `vercel.json` supplies the Vite build and output settings.
3. Add these environment variables in Vercel (Production and Preview only if you intend to use preview deployments):
   - `VITE_API_BASE_URL` = `https://YOUR-API.onrender.com` (no trailing slash).
   - `VITE_SUPABASE_URL` = Supabase Project URL.
   - `VITE_SUPABASE_ANON_KEY` = Supabase anon/public key.
4. Deploy. Open the Vercel URL and sign in with the user created in Supabase.
5. If you change environment variables, redeploy the Vercel project.

### D. Supabase Auth URL settings

In Supabase **Authentication → URL Configuration**:
- Set Site URL to the Vercel production URL.
- Add the Vercel production URL to Redirect URLs.
- Add any Vercel preview URL only if you intend to use it. Keep the Render API origin in `WEB_ORIGIN`.

### E. Optional Zerodha Kite setup

In the Kite developer console, set the redirect URL to:
`https://YOUR-API.onrender.com/api/kite/callback`

Set `KITE_API_KEY` and `KITE_API_SECRET` in Render. Kite sessions are held in backend memory and expire daily; after a Render restart or sleep, log in again. The callback uses a one-time in-memory state value.

## Existing v1.5.0 SQLite data migration

Do not delete or overwrite your original SQLite database. Keep a separate backup.

1. Deploy the Render API once so it creates the PostgreSQL schema.
2. On a computer with Node.js 24+, check out this repository and install dependencies (`npm install`).
3. Set `DATABASE_URL` in your shell to the same Supabase Session Pooler connection string used by Render.
4. Run:
   `npm run migrate:sqlite -- /absolute/path/to/portfolio.db`
5. The script copies instruments, transactions, corporate actions, prices, RSU vests and broker holdings in a transaction, preserving IDs and resetting PostgreSQL sequences.
6. Compare table counts and portfolio totals before relying on the hosted version. The migration is repeatable for rows with primary/unique keys, but always retain the original database backup.

The migration script expects the v1.5 SQLite schema. It does not upload your database file to GitHub or Vercel.

## Local development

Node.js 24+ is recommended. Copy `.env.example` to `.env` and configure Supabase Auth values. To use local SQLite during development, set `DB_DRIVER=sqlite`; the default database file is `data/portfolio.db`. Run `npm install`, then `npm run dev:server` and `npm run dev:web` in separate terminals. Open http://127.0.0.1:5173. For local browser calls, Vite proxies `/api` to `127.0.0.1:8787`.

To run the hosted PostgreSQL backend locally, set `DB_DRIVER=postgres` and `DATABASE_URL`.

## Build and tests

- `npm run build` builds the Vite frontend and typechecks the backend. `npm start` starts only the API; use Vercel for the frontend.
- `npm test` runs the existing server unit tests.
- `npm run audit` checks npm dependency advisories.

## Local usage and commands

For local development, copy `.env.example` to `.env`, set `DB_DRIVER=sqlite`, configure the three Supabase authentication values and set `WEB_ORIGIN=http://127.0.0.1:5173`, then copy `web/.env.example` to `web/.env.local`, set its Supabase URL and anon key, and leave `VITE_API_BASE_URL` blank for the Vite proxy. Run `npm install`, `npm run dev:server`, and `npm run dev:web` in separate terminals. Open http://127.0.0.1:5173. The frontend's Vite proxy forwards `/api` to the local API.

Other commands: `npm test`, `npm run build`, `npm run audit`.

## Zerodha setup
1. Create an app at https://developers.kite.trade. Check Zerodha's current pricing for API access.
2. For hosted use, set the redirect URL to `https://YOUR-API.onrender.com/api/kite/callback`.
3. Put `KITE_API_KEY` and `KITE_API_SECRET` in Render's environment variables. Never commit them.
4. Open the **Add / Import** tab and choose **Log in to Zerodha**. After that, use **Sync holdings and prices**.

Kite sessions expire daily (around 6 AM). Render restarts and free-tier sleep also clear the in-memory session, so log in again when needed. Login uses the official browser flow; do not automate your password or TOTP.

## Getting your full history
The Kite API gives current holdings, not past trades. For cost basis, XIRR and tax:
1. Download the **Tradebook** from Console (Reports, Tradebook), one file per financial year.
2. Upload each file in **Add / Import**. Re-uploading is safe because duplicates are skipped.

Holdings synced from Zerodha with no imported trades show Zerodha's average cost. They have no XIRR and no tax figures until you import the tradebook.

## Interactive Brokers (IBKR)
IBKR is import-only (no live sync). Foreign holdings are stored in INR.
1. In IBKR Client Portal, go to Performance & Reports, Flex Queries, and create a **Trade Confirmation or Activity** Flex Query with the **Trades** section.
2. Include these fields: Symbol, ISIN, Description, Asset Class, Currency, Trade Date, Buy/Sell, Quantity, Trade Price, IB Commission, Trade ID. Choose **CSV** as the format.
3. Run the query for your date range and upload the file under **Import Interactive Brokers (IBKR) trades**.

An **Activity Statement** exported as CSV (Performance & Reports, Statements) also works, because the importer finds the Trades section by itself. The Flex Query is better, since it includes a Trade ID for exact de-duplication.

How it behaves:
- Only stocks and ETFs (`STK`) are imported. Options, futures, forex and cash rows are counted as ignored.
- Each trade's price and commission are converted to INR at the ECB reference rate for that trade date (weekends use the previous business day). Rates come from [frankfurter.dev](https://frankfurter.dev); only the currency code and dates are sent. If rates can't be fetched, **nothing is imported**.
- Re-uploading is safe, and trades are matched by IBKR Trade ID. A US ticker never merges with an NSE ticker of the same name.
- **Prices:** fetched automatically (see Automatic price updates). Foreign prices can't be typed in. If a symbol has no quote it shows "No price yet" and keeps any earlier price.
- Quotes are only for US-listed tickers that Yahoo recognises under the same symbol. Positions on other exchanges, or with unusual tickers, report "no quote".
- Dividends and withholding tax are not imported. Add them by hand.

## Automatic price updates
The server refreshes prices on startup and then every `AUTO_REFRESH_MINUTES` (default 30; set `0` to turn it off, or 5 to 1440). The header shows when prices were last updated and when the next automatic update is due, and **Update prices** runs everything now. The Holdings tab reloads by itself when new prices arrive.
- **US stocks (IBKR):** Yahoo Finance, in USD.
- **NSE stocks and ETFs:** Yahoo Finance (`.NS`), in INR. This works without a Zerodha login, so rupee prices stay current after a restart.
- **Mutual funds:** AMFI NAVs, checked at most every 6 hours since they are published once a day.
- **Zerodha sync** still gives Zerodha's own prices, but needs the daily Kite login. A price is only replaced by one with the same or a newer date, so an older quote never overwrites a newer one.
- Yahoo is an unofficial endpoint that can rate-limit or change. Prices are the last session close, not real-time. A failed fetch keeps the previous price and is shown in the header. Only ticker symbols are sent.
- Rupee assets with no market feed (FD, PPF/EPF, NPS, gold, SGB, bonds, crypto) are still entered by hand in the Holdings tab.

## USD / INR display
A **USD | INR** toggle in the header (shown only when you hold foreign assets) switches how **foreign holdings** are displayed. USD is the default, and your choice is remembered in the browser. **Rupee holdings (Zerodha, mutual funds, gold and so on) are always shown in INR.**
- **IBKR holdings in USD:** the USD view shows what you actually paid in dollars. Each trade's exchange rate is stored at import, so the dollar cost doesn't drift with today's rate. Trades imported before this feature get their rate on the next re-upload of the same file.
- **Overview:** the main totals and allocation are in INR and include your foreign holdings, valued at the latest USD/INR rate (ECB reference rate, cached for an hour). A separate **Foreign holdings** card shows them in the selected currency.
- **Foreign prices** are fetched automatically in USD.
- If the live rate can't be fetched, the app says so. INR values of foreign holdings then use the rate from your last trade, and USD figures are unaffected.
- **Tax tables stay in INR in both views.** Indian tax is computed in rupees.
- The XIRR is a percentage, so it doesn't change with the currency. It is computed from rupee cash flows, so for foreign holdings it includes the effect of the exchange rate moving.

## ESPP and other foreign shares you hold outside IBKR
In **Add / Import**, under "Add a transaction", choose the class **Foreign stocks**, enter the ticker (for example `IBM`), the currency, units and the price per share in that currency. Leave "₹ per unit you paid" blank to use the market rate on that date, or type the rate you actually got. Each ESPP purchase is another Buy. The price then updates automatically like any IBKR stock. Holdings under 30 days old are left out of XIRR because annualising a few days is meaningless.

## RSUs
The company tab shows, for RSUs, each stock's **Total granted**, **Vested** and **Remaining** (units and current value), the next vest, and each grant's vest schedule with a progress bar.
- Add a grant with one line per vest: `date, units, tax-withheld units, price on vest day`. The last two are optional (`2027-03-15, 25, 9, 152.30`). Reusing a ticker and grant name adds more vests.
- **Vested shares go into Holdings by themselves.** Each vest dated before today becomes a Buy of units minus tax-withheld, costed at the market price on vest day (the usual acquisition cost for Indian tax) and that day's exchange rate. If you give a vest-day price, that is used instead. A lookup that fails stays "Pricing..." and is retried on every refresh. Vests move over as their dates pass.
- RSU shares are their own holding, separate from ESPP shares of the same ticker, so each keeps its own cost and XIRR. To sell, use Add / Import, choose Foreign stocks, Sell and "RSU shares".
- Edit or delete a vest in the table. Editing rebuilds its Holdings entry.
- Vest-day prices come from Yahoo's daily close (unofficial, unadjusted) and rates from ECB via frankfurter.dev. Check them against your broker statement if tax matters. The tax withheld by your employer is assumed to be paid in shares, as units withheld.

## ESPP and RSU shares of one company (e.g. IBM)
- **Holdings** shows one parent row per company, such as **IBM ESPP + RSU**, with the two added together. **Breakdown** shows just the ESPP and RSU totals (units, average, invested, value, P&L, XIRR) side by side. The parent's XIRR treats both together.
- **The company tab** (named after the stock, for example **IBM**; with several companies it is "ESPP & RSU" with a chip per company) holds the detail in one place: the combined figures, then **ESPP purchases**, then **RSU grants and vests**.
  - ESPP purchases can be edited, deleted or added to, and **Add several months at once** takes one line per purchase, `month or date, units, price` (for example `2026-03, 1.08, 203.68`), pasted straight from a spreadsheet. A month is dated its last day, each line gets that day's market exchange rate (add a fourth number for your own), and pasting the same lines twice does not double them. If rates can't be fetched, nothing is added.
  - RSUs are described under RSUs below. Grants and vests are added at the bottom of the same tab.
- Current prices update by themselves.

## XIRR
Every holding that has dated transactions gets an XIRR, worked out from those dates: IBKR trades, imported Console tradebooks, manual entries and RSU vests. Holdings under 30 days old are left out because annualising a few days is meaningless.
Zerodha holdings synced from Kite carry only a quantity and an average price, with no purchase dates, and Zerodha offers no API for them. Those rows show "Import trades" until you import the Console tradebook in Add / Import. Nothing is guessed.

## Holdings table
Rows alternate in shade so they are easy to follow across. Click a column header to sort, and click it again to reverse. Your last sort is remembered in the browser. Foreign holdings are ordered by their rupee value, so a USD and a rupee holding compare fairly; USD rows show "≈ ₹" underneath for that reason. Phones get a sort dropdown instead of headers.

## Version
The version shown at the bottom of the app comes from `version` in the root `package.json`.

## Other assets
Use **Add a transaction**. Pick an asset class, then set a price per unit in the Holdings tab. For an FD, PPF or EPF balance, record 1 unit at the invested amount and update the price as the balance grows.

## Customising
| What | Where |
|---|---|
| Colours, light and dark themes | `web/src/index.css` (`@theme` and `.dark` tokens) |
| Chart palette | `web/src/components/Overview.tsx` (`PALETTE`) |
| Asset classes | `server/src/domain/types.ts` and `web/src/api.ts` |
| Holding periods per asset class | `server/src/domain/fifo.ts` (`LONG_TERM_MONTHS`) |
| Tax rates and exemption | `server/src/domain/tax.ts` |

## Limitations (read before relying on the numbers)
- **Tax figures are estimates, not tax advice.** The rates are my reading of the rules after the July 2024 Budget. Verify them against current law and reconcile with Console's P&L before filing.
- Not modelled: grandfathering for shares bought before 31 Jan 2018, surcharge and cess, carried-forward losses, slab-rate tax on debt funds, and speculative or F&O income.
- Bonus shares keep the original purchase date. Splits and bonuses are entered by hand as a units multiplier (1:5 split = 5, 1:1 bonus = 2).
- Equity prices come from Zerodha sync, and mutual fund NAVs come from AMFI. IBKR positions and NSE stocks fall back to Yahoo Finance prices. Everything else (FD, PPF, gold and so on) is priced manually.
- Dividends are tracked as manual transactions. They are not imported automatically.
- **Foreign (IBKR) stocks:** gains use the exchange rate on each trade date, which is a reasonable approach but not necessarily the rule your CA will apply (Indian rules use specific TT buying rates). The 24-month long-term period in `LONG_TERM_MONTHS` is my assumption. Foreign assets also need Schedule FA disclosure, which this app doesn't produce. Check all of this with a CA.

## Security
- Hosted API binds to `0.0.0.0` behind Render's HTTPS proxy; CORS is restricted to `WEB_ORIGIN`.
- Every API route except health and the Kite OAuth callback requires a valid Supabase access token.
- The backend checks the token with Supabase Auth and enforces `SUPABASE_ALLOWED_USER_ID`; other authenticated accounts are rejected.
- Database and Kite credentials are server-side environment variables only. Never commit them.
- Inputs are validated with zod, SQL is parameterised, and errors returned to the browser are generic.
- Exported CSVs neutralise spreadsheet formula injection.
- Use the **Backup** button in the application to download all portfolio tables as JSON, and keep a copy somewhere secure. Free-tier database plans may not include automatic backups.
- This is a single-user design. Do not allow other users by removing the user-ID check without implementing per-user data ownership and row-level access controls.

## Layout
```
server/src/domain   FIFO, XIRR, FY, tax (pure, unit-tested)
server/src/ingest   Console CSV, IBKR Flex CSV, FX rates, AMFI NAV, Kite REST
server/src          db.ts, portfolio.ts (aggregation), app.ts (HTTP API)
web/src             React UI
```
