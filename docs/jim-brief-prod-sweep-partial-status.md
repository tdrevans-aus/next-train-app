# Jim brief: make the production sweep catch a stale partial refresh record

**Mode: bug-fix / product mode** (CLAUDE.md "Bug-fix lane"). This brief authorises changes to
`qa/prod-sweep.mjs`, `qa/prod-sweep-refresh-failed-gate.mjs` (or a new sibling gate registered in
`qa/run-all.mjs`), and `docs/go-live-ops.md` if behaviour it describes changes. Lane lock: not
required.

tim-review: no.

## Input

Mark's QA note on PR #572, at
https://github.com/tdrevans-aus/next-train-app/pull/572#issuecomment-8084294538. Read it with
`gh api repos/tdrevans-aus/next-train-app/issues/comments/8084294538 --jq .body`, especially
"Uncovered case (b)". #570, #571 and #572 are merged.

## Live state: don't change it

Since 26 Dec 2026, production (`NEXT_TRAIN_GTFS_BLOB_BASE` on Vercel) and the GitHub workflows (repo
variable of the same name) read snapshots and `gtfs/_refresh-status.json` from Cloudflare R2.
`GTFS_STORE=both` dual-writes R2 and Vercel Blob. This PR changes only how the sweep reads the
status record.

## The gap

The refresh writes `_refresh-status.json` part-way through a run (`partial: true`, built by
`buildReport` in `lib/gtfs-refresh.js`) and again at the end. If R2 accepts a mid-run record and then
refuses both final writes, R2 keeps `ok: true, partial: true`, and `checkRefreshStatus()` in
`qa/prod-sweep.mjs` (line 155 today) reports it as healthy. The cron itself returns 500, and Blob
says `ok: false`, but the sweep reads R2. Rider boards are not affected. A total R2 outage is
already caught by `REFRESH_STALE_AFTER_MS` (30 h).

## What to build

1. **A stale partial record is an error.** In `checkRefreshStatus`, report `status: "error"` when
   the record has `partial: true` and `ranAt` is older than a threshold. Derive the threshold from
   the cron's worst case: `api/health.js` has `maxDuration` 300 s, so a run that is still partial
   well after that has died. About 15 minutes is the suggested value; justify yours in the PR. A
   partial record younger than the threshold is a run in progress. Report it as `ok` with a detail
   that says so, and don't fail the sweep for it.
2. **Name the reason.** When the record carries `storeError`, include it in the failure detail.
   Also name the failed cities from the record's results, because today's message says
   `failed=0` and drops the city name when `storeError` alone makes `ok` false. Keep the detail
   on one line and without secrets. `storeError` should never contain any, but don't print
   anything that looks like a credential if it does.
3. **Prove it offline.** Extend `qa/prod-sweep-refresh-failed-gate.mjs` (or add a sibling gate at
   the same tier) with cases for: an old partial record (`error`), a fresh partial record (`ok`,
   in progress), an `ok: false` record with `storeError` (detail includes it), and an `ok: false`
   record with a failed city (detail names it). Keep the existing cases passing.

Out of scope, recorded here: Blob refuses the final record and R2 then refuses the rewrite, so R2
keeps a stale `ok: true` that is *not* partial. Only the 30 h staleness rule catches that. Don't
try to fix it in this PR.

## Acceptance criteria

- Mutation check, done by you and reported in the PR: revert item 1 and the old-partial case goes
  red; revert item 2 and the `storeError` and city-name cases go red; restore and it's green.
- `node qa/prod-sweep-refresh-failed-gate.mjs` (and any new gate) passes.
- `node qa/run-all.mjs --smoke` passes. If `honest-empty-state` fails, re-run it on its own once
  (known flake, about 2 in 8). The Adelaide and Boston dogfood gates can't reach their hosts from
  this session, so report them as pre-existing if they fail.
- Don't run `qa/prod-sweep.mjs` against production in a way that writes `qa/prod-sweep-state.json`.
  That file is tracked. If you do run it, restore the file with `git checkout -- qa/prod-sweep-state.json`
  before committing.

## How to run

Start a new branch `jim/prod-sweep-partial-status` from `origin/master`. Commit, push, and open one
PR against `master` (via `gh api`, REST only) that links this brief. Leave no background sleep,
poll loops or dev servers running.
