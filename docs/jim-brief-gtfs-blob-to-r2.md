# Jim brief: move GTFS timetable snapshots from Vercel Blob to Cloudflare R2

**Mode: bug-fix / product mode** (CLAUDE.md "Bug-fix lane"). This brief authorises changes to
`lib/providers/gtfs/`, `lib/gtfs-refresh.js`, `api/health.js`, `scripts/`, `qa/`, `.github/workflows/`
and `docs/`. It does **not** authorise edits to any city adapter (`lib/providers/<city>.js`,
`lib/cities/<city>/`). If you find you need one, run `node qa/lane-lock.mjs check <country>` first
and say why in the PR.

tim-review: no for the code PR. Tim approved the move on 26 Dec 2026. The cutover (secrets, copy,
switching production) is Tim's to run, after merge.

## Why

Tim wants to drop Vercel from Pro (US$20 a month, about A$400 a year) to the free Hobby plan.
Billing data for Sep to Dec 2026 (read from the Vercel billing API on 26 Dec) shows the whole bill is
the Pro fee and usage fits Hobby, **except Vercel Blob**:

- On Hobby, going over any Blob limit means "you lose access to Blob and must wait 30 days"
  (vercel.com/docs/vercel-blob/usage-and-pricing). That would take every snapshot-backed city down
  for a month.
- Blob advanced operations (uploads, lists) peaked at **1,882 in Oct** against a Hobby cap of
  **2,000**.
- Blob data transfer (Hobby cap 10 GB a month) is what suspended the store on 10 Sep
  (`docs/jim-brief-blob-transfer-reduction.md`). On Pro it is folded into a flat rate, so current
  usage cannot be seen.

R2 has no download (egress) charge and its free tier covers this size of store (about 0.15 GB).
Moving there removes both risks.

## Current shape (checked on `master` 4f37819)

- **Reads** go through `lib/providers/gtfs/blob-fixtures.js`: `GTFS_FIXTURE_BLOB_BASE` is
  `process.env.NEXT_TRAIN_GTFS_BLOB_BASE ||` the public Blob base, and every city calls
  `gtfsFixtureBlobUrl(city)`. Readers fetch over plain public HTTPS, and `static-cache.js` uses
  `If-Modified-Since` / ETag.
- **Objects** in the store: `gtfs/<city>.zip` (snapshot), `gtfs/<city>.json` (manifest,
  `snapshot-manifest.js`), and `gtfs/_refresh-status.json` (written by `lib/gtfs-refresh.js`, read by
  `qa/prod-sweep.mjs`).
- **Writes** all go through an injected `putImpl(pathname, body, opts)` with options
  `access: "public"`, `allowOverwrite: true`, `contentType`, and for the status record
  `cacheControlMaxAge: 60`. Callers that inject it:
  - `api/health.js` (Vercel cron `17 3 * * *`, pinned `syd1`, because Canberra's host blocks US
    egress)
  - `scripts/refresh-hand-published-gtfs.mjs` (GitHub Actions `refresh-hand-published-gtfs.yml`,
    daily `23 3 * * *`)
  - `scripts/publish-*-to-blob.mjs` (manual and `publish-gtfs-snapshot.yml`, workflow_dispatch only)
- `qa/lib-bare-import-gate.mjs` fails any **bare npm import** in a non-`api/` file reachable from
  `api/*.js`. That is why `@vercel/blob` is only imported under `api/` and in scripts.

## What to build

1. **An R2 `putImpl` with no new npm dependency.** Sign S3-compatible `PUT` requests to
   `https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com/<R2_BUCKET>/<key>` with AWS Signature V4, using
   only `node:crypto` and global `fetch`. Map the Blob options to headers: `contentType` →
   `Content-Type`; `cacheControlMaxAge: n` → `Cache-Control: public, max-age=n`; snapshots and
   manifests get a short `Cache-Control` too (pick and justify a value). Overwrite is R2's default.
   Return `{ url }` built from the public read base, so callers that log or return the URL keep
   working. Credentials come from `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and
   `R2_BUCKET`. Never log them.
2. **Dual-write during the transition.** Add a small selector that every caller uses instead of
   building its own `putImpl`. `GTFS_STORE=blob` (the default, today's behaviour), `r2`, or `both`.
   With `both`, write to R2 first and then Blob. If either fails, the whole write fails with an error
   naming the store. Then a missed write can never leave the two stores silently different. Wire it
   into all of the injecting callers listed above. Keep `@vercel/blob` imports where they are today,
   so the bare-import gate still passes.
3. **A one-off copy, run by Tim in GitHub Actions.** Write `scripts/copy-gtfs-blob-to-r2.mjs` and a
   `workflow_dispatch`-only workflow. The script enumerates every object above: derive the city list
   from code (every `gtfsFixtureBlobUrl("…")` key, including `melbourne-vline`) and don't hard-code a
   list that can drift. It downloads each from the current public Blob base, uploads it with the R2
   `putImpl`, then re-downloads it from the **R2 public base** and compares SHA-256. Report one line
   per object (copied, missing at source, or hash mismatch) and exit non-zero on any mismatch. Add
   `--dry-run`. Secrets come from repo secrets only (names as in item 1, plus
   `R2_PUBLIC_BASE`).
4. **The read switch stays an env var.** Don't change the default base in code in this PR. Cutover
   is Tim setting `NEXT_TRAIN_GTFS_BLOB_BASE` on Vercel to the R2 public base (for example
   `https://pub-<hash>.r2.dev/gtfs`) and redeploying. Rollback is unsetting it. Make sure nothing else
   hard-codes the Blob host (`qa/fixtures/gtfs-snapshots/*/README.md` text can stay; code and QA
   scripts must use the constant).
5. **Docs.** Add a "Snapshot storage (R2)" section to `docs/go-live-ops.md`: what's stored, the env
   vars, the copy workflow, the cutover and rollback steps below, and the later clean-up (set
   `GTFS_STORE=r2`, remove Blob writes and `@vercel/blob`, delete the Blob store).

## Acceptance criteria

- With no new env vars set, behaviour is byte-for-byte unchanged: same reads, same Blob writes.
- The R2 signer is proven offline. Add `qa/gtfs-r2-put-gate.mjs`: it checks the SigV4
  `Authorization` header against a fixed request with known credentials and a fixed date (use a
  published AWS SigV4 test vector or an independently derived expected value, not your own code's
  output), checks the option-to-header mapping, and checks that credentials never appear in thrown
  errors or logs. No network.
- The selector is proven offline in the same or a sibling gate: `blob`, `r2` and `both` call the
  right fakes in the right order, and `both` fails loudly when either fake throws.
- The copy script's `--dry-run` runs locally against the public Blob base and lists every object,
  with no credentials set. Paste its output in the PR. This session's network allows the Blob host,
  but Node's built-in `fetch` only uses the session proxy when run with `NODE_USE_ENV_PROXY=1`.
- `node qa/lib-bare-import-gate.mjs` passes.
- `node qa/run-all.mjs --smoke` passes, with the new gate(s) registered at the smoke tier.
- No secret values anywhere in the diff, the PR or the logs.

## Cutover (Tim, after merge; list these in the PR description)

1. Create a Cloudflare account and an R2 bucket (for example `next-train-gtfs`), and enable its
   public `r2.dev` URL. Cloudflare rate-limits `r2.dev`, but reads here are server-side and cached
   for 6 hours per instance. A custom domain can replace it later by changing one env var.
2. Create an R2 API token with Object Read & Write on that bucket only. Add `R2_ACCOUNT_ID`,
   `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` and `R2_PUBLIC_BASE` as GitHub repo secrets
   and as Vercel production env vars.
3. Set `GTFS_STORE=both` on Vercel and in the two refresh/publish workflows. Run the copy workflow.
   It must report zero mismatches.
4. Set `NEXT_TRAIN_GTFS_BLOB_BASE` on Vercel to the R2 public base and redeploy. Run the
   "Production sweep" workflow. Every city must match its last pre-cutover result.
5. After a week of green six-hourly sweeps, set `GTFS_STORE=r2`. The Blob clean-up is a later PR.

## Jim: how to run this

- Work in your worktree, on a new branch `jim/gtfs-blob-to-r2`. Commit, push, and open a PR against
  `master` that links this brief. Leave no background sleep or poll loops running.
- Run `qa/lib-bare-import-gate.mjs`, your new gate(s), and `node qa/run-all.mjs --smoke` before
  pushing.
- Leave anything that needs real R2 credentials untested and say so in the PR. You have none, and
  must not ask for any.
