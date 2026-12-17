# Brief: Render migration proof of concept (PoC)

Requested by Tim, 17 Dec 2026. For Claude Code working in `tdrevans-aus/next-train-app` (default branch `master`).

## Goal and scope

Prove that Next Train runs on a **Render Web Service, 0.5 CPU / 512 MB (plan `0.5c-512mb`, US$7 a month)** with the same behaviour as production on Vercel.

- Production stays on Vercel, untouched. No DNS changes, no custom domain, no app store builds, no Vercel project or setting changes.
- Do not change the hard-coded `https://next-train-app.vercel.app` in `public/app.js`, `public/city-session.js`, `public/help-coverage.js`, `android/.../NextTrainApiClient.java` or `ios/Shared/NextTrainApiClient.swift`. Moving the apps to a custom domain is a separate, later step.
- Work on a new branch (for example `render-poc`) and open a PR against `master`. **Do not merge.**
- The app is not Next.js. It is static files in `public/` plus Node handlers in `api/`, and Vercel uses `"framework": null`. On Render it runs as one long-lived Node server.

## What the repo does today (checked on `master`, 17 Dec 2026)

- `dev-server.js` is an Express app. It already honours `PORT` (then `QA_PORT`, then 3000), listens on `0.0.0.0`, and wires the `/api/*` routes by hand. `npm start` runs it. It is **not** a drop-in copy of production (see code changes below).
- `package.json`: `"engines": {"node": ">=22"}`, `.nvmrc` is `22`, CI and the refresh workflow use Node 22, `"type": "module"`, `postinstall` runs `patch-package`. The browser bundles in `public/` are committed, so no build step is needed.
- `vercel.json`: cron `/api/health` at `17 3 * * *` UTC; `api/health.js` pinned to region `syd1` with `maxDuration` 300; headers for `/api/(.*)` and for everything else.
- GTFS snapshots: `lib/providers/gtfs/blob-fixtures.js` reads public Vercel Blob URLs, with `NEXT_TRAIN_GTFS_BLOB_BASE` overriding the base.
- Sweep: `npm run sweep:prod` runs `qa/prod-sweep.mjs`; `PROD_SWEEP_BASE` sets the target (default `https://next-train-app.vercel.app`). The "Production sweep" workflow accepts a `base` input on manual dispatch.
- Secrets: never print, log or commit env var values.

## Deliverables

### 1. `render.yaml` (Blueprint), repo root

One web service:

- `type: web`, `runtime: node`, `region: singapore`, `plan: 0.5c-512mb`, `branch: render-poc` (or the PR branch used), `autoDeployTrigger: commit` only for that branch.
- Region: Render lists Oregon, Ohio, Virginia, Frankfurt and Singapore (https://render.com/docs/regions, checked 17 Dec 2026). There is no Sydney region, and Singapore is the closest to Australia. The Canberra GTFS host (`transport.act.gov.au`) serves a Cloudflare challenge to US egress (`lib/gtfs-refresh.js`), so the refresh must not run from a US region. That matters in phase 2, not for the PoC, which does not refresh.
- Node: set `NODE_VERSION` to `22` to match `.nvmrc` and CI. Render reads `.nvmrc` too, but set it explicitly.
- Build: `npm ci`. Start: `node dev-server.js` (or a small production entry file if you split one out).
- `healthCheckPath: /api/health`.
- Env vars: list names with `sync: false` so Tim enters values in the dashboard. Never put values in the file.

### 2. Headers to match production

Set these in Express. Render's custom header rules are documented for static sites.

Match what production **actually returns**, which differs from the text of `vercel.json` (checked with `curl` on 17 Dec 2026):

| Path | Header | Production value |
| --- | --- | --- |
| `/api/*` | `Access-Control-Allow-Origin` | `*` |
| `/api/*` | `Access-Control-Allow-Methods` | `GET, OPTIONS` (feedback: `POST, OPTIONS`) |
| `/api/*` | `Access-Control-Allow-Headers` | `Content-Type` (feedback: `Content-Type, Accept`) |
| `/api/*` | `Cache-Control` | `s-maxage=15, stale-while-revalidate=30`, unless the handler sets its own (for example `no-store`, `public, s-maxage=300`, `public, s-maxage=3600`) |
| other paths | `X-Content-Type-Options` | `nosniff` |
| other paths | `X-Frame-Options` | `DENY` |
| other paths | `Referrer-Policy` | `strict-origin-when-cross-origin` |
| other paths | `Permissions-Policy` | `camera=(), microphone=(), payment=(), geolocation=(self)` |
| other paths | `Content-Security-Policy-Report-Only` | copy the exact value from `vercel.json` |
| other paths | `Access-Control-Allow-Origin` | `*` (returned by Vercel, not set in `vercel.json`) |
| other paths | `Cache-Control` | `public, max-age=0, must-revalidate` |

`vercel.json` lists `GET, POST, OPTIONS` and `Content-Type, Accept` for `/api/(.*)`, but the handlers' own CORS (`lib/api-cors.js`) overrides that in production. Record the header diff for every route in the report.

### 3. Minimal code changes so `dev-server.js` behaves like production

Each item below is a difference found on `master`:

1. **Feedback:** `dev-server.js` `POST /api/feedback` forwards to `https://next-train-app.vercel.app/api/feedback`. In production mode, run the real `api/feedback.js` handler instead, so Render does not depend on Vercel.
2. **Health:** the dev `/api/health` omits the `stale` field that `api/health.js` returns. Match production, without loading `lib/gtfs-refresh.js` on a plain GET.
3. **Dev-only routes and fixtures:** `GET /api/fixtures` returns 404 on production but is served by `dev-server.js`. `?fixture=` is honoured on `/api/next-train`, `/api/board`, `/api/directions`, `/api/destinations` and `/api/cities`. `/design` is served by `dev-server.js` but returns 404 on production. Turn these off in production mode. `/api/dev/board` already returns 404 unless `ALLOW_CITY_PROBES=1`; make sure that stays off on Render.
4. **Static caching:** `dev-server.js` sets `Cache-Control: no-store` on `.js` files. Production returns `public, max-age=0, must-revalidate`.
5. **Errors:** add a final Express error handler that returns a generic JSON 500, and handlers for unhandled promise rejections, so one bad request cannot take the single server down. Do not leak stack traces.
6. Keep local development and CI behaviour unchanged. Gate production behaviour behind an explicit flag (for example `NODE_ENV=production` set in `render.yaml`).

### 4. Env var checklist (names only, never values)

From code on `master`: `TFNSW_API_KEY`, `TRAFIKLAB_API_KEY`, `TRAFIKLAB_API_KEY_RT`, `MBTA_API_KEY`, `WMATA_API_KEY`, `VIC_OPENDATA_API_KEY`, `VASTTRAFIK_CLIENT_ID`, `VASTTRAFIK_CLIENT_SECRET`, `TRANSLINK_API_KEY`, `TFWM_API_APP_ID`, `TFWM_API_APP_KEY`, `TFL_APP_KEY`, `SWIFTLY_API_KEY`, `STIB_API_KEY`, `NTA_API_KEY`, `METROLINK_API_KEY`, `METLINK_API_KEY`, `GOLEMIO_API_KEY`, `DIGITRANSIT_SUBSCRIPTION_KEY`, `DARWIN_LDB_TOKEN`, `CTA_TRAIN_TRACKER_KEY`, `BART_API_KEY`, `AT_API_KEY`, `ADELAIDE_METRO_API_KEY`, `EDINBURGH_BUSTRACKER_KEY`, `REJSEPLANEN_API_KEY`, `ACT_GTFS_CLIENT_ID`, `ACT_GTFS_CLIENT_SECRET`, `ACT_GTFS_BASIC`, `FEEDBACK_WEBHOOK_URL`, `FEEDBACK_TO`, `NODE_ENV`, `NODE_VERSION`.

- `NEXT_TRAIN_GTFS_BLOB_BASE`: leave unset for the PoC, so the default public Blob base is used.
- Do not set `ALLOW_CITY_PROBES`, `CI`, `CRON_SECRET` or `BLOB_READ_WRITE_TOKEN` on the PoC service. The PoC does not refresh snapshots.
- Compare this list with the env var names on the Vercel project (names only) and report any differences.

## Timetable files

For the PoC, keep reading snapshots from the existing public Vercel Blob URLs. No change.

Write a **phase 2 plan** in the PR description or a doc, but do not do it:

- Copy the snapshots to Cloudflare R2 and point `NEXT_TRAIN_GTFS_BLOB_BASE` at the new base.
- Change the refresh writers from `@vercel/blob` `put` to R2.
- Move the Vercel cron refresh (canberra, newcastle, brisbane, gold-coast, currently `/api/health` with `CRON_SECRET`) into the existing daily "Refresh hand-published GTFS snapshots" GitHub Actions workflow (runs `23 3 * * *` UTC).
- Test the Canberra download from wherever that job runs.

## Test plan

1. **Sweep:** run `PROD_SWEEP_BASE=<render url> npm run sweep:prod` and `PROD_SWEEP_BASE=https://next-train-app.vercel.app npm run sweep:prod`, and compare the results city by city. Do not let a Render run overwrite production sweep state used by the scheduled workflow.
2. **Route parity:** for every `/api` route (board, cities, city-stations, country-stations, coverage-notes, destinations, directions, feedback preflight only, health, next-train, ready), plus `/`, `/about.html` and a few static files, call the same request on Render and on production. Compare status, body and headers. Ignore fields that change with time (departure times, `ts`, generated timestamps) and list which fields were ignored. Do not POST real feedback.
3. **Dev-only paths:** confirm `/api/fixtures`, `/api/dev/board`, `/design/...` and unknown paths return 404 on Render, as on production.
4. **Memory:** record RSS at idle after start, peak RSS during the full sweep, and RSS after the sweep. Read it from Render's metrics or from inside the process.
5. **Restart and cold behaviour:** trigger a manual redeploy or restart, and record time until `/api/health` answers and the latency of the first requests after restart, including the first request for a Blob-backed city.
6. **Latency:** from Perth, measure at least 30 requests per route to each host, interleaved, and report p50 and p95.

### Pass/fail criteria

- **Pass** only if all of these hold:
  - No route differs in status or body (time-varying fields aside), and headers match the table above.
  - The sweep result on Render matches production for every city.
  - Peak RSS during the sweep stays **under about 400 MB** on the 512 MB instance, with no out-of-memory restarts.
  - p95 latency from Perth is comparable to production. Report the numbers; do not claim a threshold was agreed.
- Anything else is a **fail** or a **conditional pass** with the differences listed.

## What Tim does

- Creates the Render account and the service from the Blueprint (or connects the repo), and chooses the paid 0.5 CPU / 512 MB plan.
- Pastes env var values into the Render dashboard himself.
- Claude must never ask for, receive, print or commit secret values. If a value is needed and missing, stop and ask Tim to add it.
- Decides whether to keep or delete the PoC service afterwards. The service costs money while it exists.

## Report back

In the PR description and your reply:

- PR link and Render URL.
- Parity table: route, status match, body match, header match, notes.
- Sweep comparison.
- Memory numbers (idle, peak, after sweep) and restart numbers.
- Latency p50 and p95 from Perth for both hosts.
- Env var name differences, if any.
- A go / no-go recommendation for moving Next Train to Render, with reasons.

## Rules

- Australian English in docs and the PR, plain words, no em-dashes.
- Do not invent numbers. Report only what you measured or read, and say when something was not measured.
- No changes to production, Vercel, DNS or app stores. Do not merge.
