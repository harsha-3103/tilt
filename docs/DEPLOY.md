# Deploying

One Railway service runs everything: the API, the Connect page (`/connect`) and the jobs.
Live URL: https://tiltserver-production.up.railway.app (also `LIVE_SERVER_URL` in `packages/core/src/config.ts`).
Check it any time: `curl https://tiltserver-production.up.railway.app/health` should answer `{"ok":true,"db":true}`.

## Railway service settings
| Setting | Value |
|---|---|
| Source | GitHub repo `tilt`, branch `main` |
| Root directory | `/` |
| Builder | Dockerfile (the `Dockerfile` at the repo root; Railway uses it automatically) |
| Custom build / start command | none (the Dockerfile runs `pnpm run build`, then `pnpm start`) |
| Watch paths | none (every push to `main` redeploys) |
| Pre-deploy command | `pnpm migrate` (database migrations, once per deploy, before it goes live) |
| Healthcheck path | `/health` (always 200 while the process runs; `db` says if Neon answered) |
| Serverless | off (the market snapshot job must keep running) |

Why a Dockerfile and not `railway.json`: Railway deprecated `railway.json` for new services (read until 2027-01-01). See LEARNING module 7.

## Variables (names only: values live in Railway and in your local `.env`, never in git)
| Name | What it is |
|---|---|
| `DATABASE_URL_POOLED` | Neon pooled connection string: what the app uses |
| `DATABASE_URL` | Neon direct connection string: only `pnpm migrate` uses it (the pooler can't run migrations) |
| `COINGECKO_API_KEY` | CoinGecko Analyst key |
| `HELIUS_API_KEY` | Helius RPC key |
| `PUBLIC_URL` | `https://${{RAILWAY_PUBLIC_DOMAIN}}` (a Railway reference, resolves to the live URL). Sets the sign-in domain and the one web origin CORS allows |
| `PORT` | `8787` (the server listens on it, on 0.0.0.0) |

If `DATABASE_URL_POOLED`, `COINGECKO_API_KEY`, `HELIUS_API_KEY` or `PUBLIC_URL` is missing, the server exits at boot with a line naming only the missing ones (Deploy Logs). A missing `DATABASE_URL` fails the pre-deploy step instead, and the previous version stays live.
After rotating a secret (like the Neon password): update it in Railway's Variables tab (that redeploys) AND in your local `.env`.

## Redeploy
- Normal: push to `main`. Railway builds the Dockerfile, runs `pnpm migrate`, starts the new version, and switches traffic only once `/health` answers.
- Same code again (e.g. after changing a variable): Railway dashboard -> the service -> Deployments -> the latest -> ⋮ -> Redeploy.
- A failed build or failed pre-deploy keeps the previous version live. Read Build Logs / Deploy Logs for the reason.

## Roll back
1. Railway dashboard -> the service -> Deployments -> pick the last good deployment -> ⋮ -> Rollback.
2. Then fix forward in git (`git revert <bad commit>` and push), or the next push brings the bad code back.

Rollback does NOT undo database migrations. Keep migrations additive (new tables or columns, nothing renamed or dropped in the same deploy as code that needs the change), so the previous version still works on the newer schema.

## Point the extension at local or live
The extension talks to the live server by default. The manifest lists both servers, so switching never changes the extension ID (`oihecfpplelanbilbbobdgehgkdbkdge`) or the trader's install.

| Want | Build with | Then |
|---|---|---|
| Live (default) | `pnpm --filter @tilt/extension build` | reload the extension |
| Local server | `pnpm --filter @tilt/extension build:local` (= `TILT_SERVER_URL=http://localhost:8787 wxt build`) | run `pnpm --filter @tilt/server dev`, reload the extension |
| Any other server | `TILT_SERVER_URL=https://... pnpm --filter @tilt/extension build` | add its origin to the manifest in `apps/extension/wxt.config.ts` first |

The build prints `[build] extension talks to <url>`. The popup's Connect wallet button opens that server's `/connect`.
Sessions live in the database. If local and live use the same Neon database, your session keeps working after a switch. If not, the other server answers 401, the extension forgets the token, and you connect again from the popup. Either way the background only ACCEPTS a new session from the Connect page of the server it was built for.

Reload in Chrome after any extension build: `chrome://extensions` -> Tilt -> the reload arrow, then reload open jup.ag tabs.
