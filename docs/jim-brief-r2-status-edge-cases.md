# Jim brief: R2 refresh status edge case and a weak gate assertion

**Mode: bug-fix / product mode** (CLAUDE.md "Bug-fix lane"). This brief authorises changes to
`lib/gtfs-refresh.js`, `lib/providers/gtfs/store-put.js`, `lib/providers/gtfs/r2-put.js`,
`api/health.js` and `qa/gtfs-r2-put-gate.mjs`, plus `docs/go-live-ops.md` if behaviour it describes
changes. Lane lock: not required, because no city adapter is touched.

tim-review: no.

## Input

Mark's QA note on PR #571, at
https://github.com/tdrevans-aus/next-train-app/pull/571#issuecomment-8083762167. Read it with
`gh api repos/tdrevans-aus/next-train-app/issues/comments/8083762167 --jq .body`. He passed #571 and
flagged the two items below. #570 and #571 are merged (master `be35f32` or later).

## Live state: don't change it

Production runs `GTFS_STORE=both` on Vercel and in the GitHub repo variables. Riders still read from
Blob, because `NEXT_TRAIN_GTFS_BLOB_BASE` is not set yet. With `blob`, `both` or no setting,
behaviour must be the same as today, except for the fix in item 2.

## 1. The gate's "a stuck R2 fails the run" assertion proves nothing

In `qa/gtfs-r2-put-gate.mjs`, the case for a stuck R2 empties the city lists. So `ok` in the report
is already `false` (in `buildReport`, `ok` is
`!storeError && failed.length !== results.length`, at `lib/gtfs-refresh.js:341` today) before R2
matters. Mark showed that removing `!storeError &&` leaves the gate green.

Fix: give the case at least one city that would otherwise succeed, so the only reason for
`ok: false` is the R2 failure. Assert `ok === false` and that `storeError` is present.

## 2. In `both` mode, a failed final status write to R2 leaves a Blob record saying `ok: true`

If only the last `_refresh-status.json` write to R2 fails, the cron responds 500, but the copy of
the record written to Blob says `ok: true`. `qa/prod-sweep.mjs` reads that record (from whichever
base is configured), so it would treat the run as healthy. Mark reproduced this.

Fix: whatever status record ends up stored in either place must not claim success when any store
write in the run failed, including the status write itself. One way: if the R2 status write fails,
write the Blob copy with `ok: false` and a `storeError` naming the R2 status write. If you choose
another design, say why in the PR. Don't change the record's existing fields; only add or set
`storeError` and `ok`.

## Acceptance criteria

- The gate has a case for item 1 and one for item 2 (a fake R2 that fails only on
  `_refresh-status.json`, then check the Blob copy's `ok` and `storeError`).
- Mutation check, done by you and reported in the PR: remove `!storeError &&` and the gate goes red;
  revert the item 2 fix and the gate goes red; restore both and it's green.
- `node qa/gtfs-r2-put-gate.mjs`, `node qa/lib-bare-import-gate.mjs` and the existing
  `gtfs-refresh-*` gates pass.
- `node qa/run-all.mjs --smoke` passes. If `honest-empty-state` fails, re-run it on its own once. It
  is a known pre-existing flake that fails about 2 in 8 runs. Report what happened, and don't change
  that test. Adelaide and Boston dogfood gates can't reach their hosts from this session, and
  `no-live-feed-stops-gate` fails on master too, so report those as pre-existing if they fail.
- No secret values anywhere.

## How to run

Start a new branch `jim/r2-status-edge-cases` from `origin/master`. Commit, push, and open one PR
against `master` (via `gh api`, REST only) that links this brief. Leave no background sleep or poll
loops running.
