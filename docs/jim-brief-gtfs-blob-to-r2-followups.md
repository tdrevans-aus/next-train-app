# Jim brief: fix Mark's review notes on PR #570 (GTFS snapshots, Blob to R2)

**Mode: bug-fix / product mode** (CLAUDE.md "Bug-fix lane"). Same authorisation as the parent
brief, `docs/jim-brief-gtfs-blob-to-r2.md` (on branch `jim/gtfs-blob-to-r2`), plus
`.github/workflows/ci.yml` and `.github/workflows/write-city-directions.yml`. Lane lock: not
required, because no city adapter is touched.

tim-review: no.

## Input

Mark's QA note on PR #570 (head c4d58fc), at
https://github.com/tdrevans-aus/next-train-app/pull/570#issuecomment-8081890719. Read it in full
with `gh api repos/tdrevans-aus/next-train-app/issues/comments/8081890719 --jq .body`. Mark passed
the PR. These are his non-blocking follow-ups, which Tim wants fixed before the cutover.

## Work on the existing PR

Check out `jim/gtfs-blob-to-r2`, merge `origin/master` into it (master now has the refreshed Sydney,
Brisbane and Gold Coast fixtures from PR #569), and push new commits to the same branch. Don't open a
new PR, and don't rewrite or force-push the branch.

## What to fix

1. **Workflows that read snapshots but don't get the storage settings.** `write-city-directions.yml`
   reads snapshots and doesn't receive `NEXT_TRAIN_GTFS_BLOB_BASE` (or `GTFS_STORE`, if it writes).
   Give it the same repo-variable wiring as the four workflows #570 already changed. Then audit every
   workflow under `.github/workflows/`, `ci.yml` included. For each one, record in the PR whether it
   reads or writes snapshots, and whether it now gets the variables. "Doesn't touch snapshots" needs
   a reason (for example, it only runs offline gates that use committed fixtures).
2. **R2 secrets visible to install scripts.** `publish-gtfs-snapshot.yml` sets the R2 secrets at job
   level, so `npm ci` lifecycle scripts can read them. Scope `R2_*` secrets (and
   `BLOB_READ_WRITE_TOKEN`, if it has the same problem) to the steps that upload, in every workflow
   that #570 touched or that item 1 adds. No install or test step may see an upload secret.
3. **A hanging R2 can outlast the health cron.** Today about 183 s per object is possible, against
   `api/health.js`'s 300 s `maxDuration`. Add a per-request timeout to the R2 writer and an overall
   time budget for the refresh, so a stuck R2 fails the run with a clear error well inside 300 s.
   Leave time for the Blob write in `both` mode, and for `_refresh-status.json` to be written.
   Choose the numbers, justify them in the PR, and prove the timeout offline in
   `qa/gtfs-r2-put-gate.mjs` (with a fake `fetch` that never resolves).
4. **The copy passes when a snapshot zip is missing.** `scripts/copy-gtfs-blob-to-r2.mjs` must exit
   non-zero if any expected `.zip` is missing at the source. A missing manifest (`.json`) stays a
   warning. Today amsterdam, goteborg and rotterdam have none. For goteborg, which is live, find out
   from the code why it has no manifest, and say in the PR whether that is expected or a gap. Don't
   fix a goteborg gap here. Report it.
5. **Copy timing.** In `docs/go-live-ops.md`'s R2 section and in the copy workflow's description,
   say to run the copy away from the 03:17 UTC health cron, the 03:23 UTC hand-published refresh,
   and any manual publish. If cheap, have the copy workflow refuse to start between 03:00 and 04:00
   UTC unless forced with an input.

## Acceptance criteria

- With no new env vars or repo variables set, behaviour is unchanged.
- `node qa/gtfs-r2-put-gate.mjs` covers the new timeout and the missing-zip exit, and goes red if
  either is removed (do your own mutation check, and say so in the PR).
- `node qa/lib-bare-import-gate.mjs` passes.
- The copy dry run, run with `NODE_USE_ENV_PROXY=1` because Node's `fetch` needs it to use this
  session's proxy, exits 0 today (every zip is present). Paste its summary line.
- `node qa/run-all.mjs --smoke` passes. If `honest-empty-state` fails, re-run it on its own once. It
  is a known pre-existing timing flake that fails about 2 in 8 runs on master. Report what happened,
  and don't change that test in this PR.
- The PR description gains a "Review follow-ups" section listing items 1 to 5 and the workflow audit
  table.
- No secret values anywhere.

## How to run

Commit, push to `jim/gtfs-blob-to-r2`, and add a PR comment (with `gh api`, REST only) linking this
brief and summarising the changes. Leave no background sleep or poll loops running.
