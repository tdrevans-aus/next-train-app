# Jim brief — prod sweep must flag a stale mid-run refresh record, and name storeError

Mode: bug-fix / product (CLAUDE.md "Bug-fix lane"). tim-review: no (monitoring tooling only;
no copy, IA or API response shape changes). Lane lock: not required (no `lib/providers/<city>`
change). Written 26 Dec 2026 by the top-level session, from Mark's QA note on PR #572
(https://github.com/tdrevans-aus/next-train-app/pull/572#issuecomment-8084294538).

## Background

GTFS snapshots and `gtfs/_refresh-status.json` are now read from Cloudflare R2
(`NEXT_TRAIN_GTFS_BLOB_BASE` points at R2 on Vercel production and as a GitHub repo variable,
so `qa/prod-sweep.mjs` now reads the R2 copy). `GTFS_STORE=both` dual-writes R2 and Vercel
Blob through `lib/providers/gtfs/store-put.js` (`createGtfsPut`). `lib/gtfs-refresh.js`
`runGtfsRefresh` writes the status record several times per run: a mid-run snapshot
(`partial: true`) via `persist()`, then a final record (`partial: false`). Each write gets a
fresh `ranAt` (`buildReport`). After PR #572 a failed store write sets `putImpl.storeError`,
the record gets `ok: false` + `storeError`, and the failed final record is rewritten once.

## Symptom (reproduced by Mark on PR #572)

R2 accepts a mid-run record (`ok: true, partial: true`), then refuses both the final write and
its one rewrite. The cron response and Blob's copy say `ok: false`, but **R2 keeps the stale
`ok: true, partial: true` record**, and `checkRefreshStatus()` (`qa/prod-sweep.mjs` ~line 155)
reads it as healthy ("1/1 cities ok") for up to 30 h, until the staleness rule fires.
The same blind spot covers a run killed mid-way (Vercel kills the function at `maxDuration`
without the final write): the last partial record stays and reads as healthy.

Second, weaker-message problem: when `storeError` makes `ok` false, the `!report.ok` branch
fires first and says `last refresh run reported failure (ranAt=…, failed=0)`: it doesn't name
`storeError`, and if a city also failed, it now hides that city's name (that branch wins over
the per-city branch that names it).

Not rider-facing: boards don't read this record. A total R2 outage is still caught by the 30 h
staleness rule (`REFRESH_STALE_AFTER_MS`).

## Fix (Mark's suggested minimum, adopted)

1. **Stale partial record → error.** In `checkRefreshStatus()`, when `report.partial === true`
   and `ranAt` is older than a new constant (about 15 minutes, e.g.
   `PARTIAL_STALE_AFTER_MS = 15 * 60 * 1000`), return `status: "error"` with a detail that says
   the last record is a mid-run snapshot that was never finalised (final status write failed or
   the run was killed), and includes `ranAt`. This applies whatever `ok` says. A partial record
   younger than the threshold is a run in progress: leave it to the existing checks (don't flag
   it). A missing/unparsable `ranAt` on a partial record is already caught by the staleness
   branch; keep that behaviour.
   **Justify the threshold in a code comment**: the cron (`/api/health`, `17 3 * * *`) has
   `maxDuration: 300` in `vercel.json`, and every status write refreshes `ranAt`, so a live
   run's latest partial record is never more than 300 s old while the run is alive; once the
   function is past 300 s it is dead and no final record is coming. 15 min = 3× that cap, which
   absorbs the record's 60 s `cacheControlMaxAge`, CDN/clock skew and the gap between the last
   partial write and the kill, without a false alarm on a sweep that lands mid-run. (The sweep
   runs at `:43` every 6 h, `.github/workflows/prod-sweep.yml`, i.e. 26 min after the 03:17
   cron, so in practice it will only ever see a finished or dead run.) Keep the constant next
   to `REFRESH_STALE_AFTER_MS`.
2. **Name `storeError` and failed cities in the failure message.** In the `!report.ok` branch
   (and the new partial branch, if the record carries them), include `storeError` verbatim when
   present, and name each failed city with its error (`city — error`, same format as the
   existing per-city branch; reuse one helper rather than duplicating the formatting). Keep the
   existing `reported failure` wording so the existing case 3 assertion still holds. The point
   is that `failed=0` with no reason, or a failure that drops the city name, can't happen.
3. **Gate.** Extend `qa/prod-sweep-refresh-failed-gate.mjs` (already registered in both
   `run-all.mjs` lists; no registration change needed if you extend it) with offline cases:
   - a: `partial: true, ok: true`, `ranAt` 20 min ago → `error`, detail mentions partial /
     not finalised.
   - b: `partial: true, ok: true`, `ranAt` 1 min ago → `ok` (run in progress, no false alarm).
   - c: `partial: false, ok: false, storeError: "GTFS_STORE=both: write to r2 store failed …"`,
     `failed: 0` → `error`, detail contains the `storeError` text.
   - d: `ok: false, storeError` set, and one city `ok: false` with an error → `error`, detail
     contains both the `storeError` text and the city id + its error.
   - Existing cases 1–3 must still pass unchanged.
   Update the gate's header comment to cite this brief.
4. **Mutation check (Jim does it before pushing, Mark repeats it):** revert only the
   `qa/prod-sweep.mjs` change, keep the new gate cases, and confirm a, c and d go red (b may
   stay green — it's the no-false-alarm guard). Record the result in the PR description.
5. Update the comment block above `checkRefreshStatus()` to describe the new partial check.

Do not touch `lib/gtfs-refresh.js`, `store-put.js`, the record shape, `GTFS_STORE`, any Vercel
or GitHub setting, or any production setting. Sweep-side policy only.

## Known residual (out of scope — record, don't fix)

Blob refuses the final record and R2 then refuses the rewrite: R2 writes first, so it has
already accepted the final `ok: true, partial: false` record; Blob's refusal sets `storeError`, and
the `ok: false` rewrite is then refused by R2, which keeps the `ok: true, partial: false` record —
neither item above catches it (it isn't partial, and isn't stale until 30 h). Mark noted this on
PR #572. Closing it needs a writer-side change (e.g. R2 write ordering or a separate
"finalised" marker), which is a separate brief if Tim wants it. Mention it in the PR
description's "not covered" section.

## Acceptance criteria

- `checkRefreshStatus()` returns `error` for a partial record older than the threshold, and the
  threshold is justified in a comment against the 300 s `maxDuration`.
- A fresh partial record still returns `ok`.
- The `!report.ok` message includes `storeError` when present and names failed cities.
- `node qa/prod-sweep-refresh-failed-gate.mjs` passes with the new cases, and goes red on cases
  a, c, d with the `qa/prod-sweep.mjs` change reverted.
- `node qa/run-all.mjs --smoke` passes. Known exceptions that may fail for reasons unrelated to
  this change: the flaky `honest-empty-state`, and the Adelaide and Boston dogfood gates (they
  need network this session doesn't allow). Report any other failure.
- Also run `qa/gtfs-refresh-status-cache-gate.mjs` and `qa/gtfs-refresh-partial-status-gate.mjs`
  (they exercise neighbouring code) — both must pass.
- One PR against `master`, linking this brief, with the mutation-check result and the residual.
