# Jim brief — Sydney local GTFS calendar fixture expired 20 Dec; QA nightly (and every PR's web-qa) red

tim-review: no (QA fixtures/tooling only; no production or rider-facing change)
Lane: bug-fix / product mode (CLAUDE.md "Bug-fix lane"). Written 21 Dec 2026 by the prod watcher (controller).

## Symptom
`QA nightly` run 50759580306 (21 Dec 2026 08:23 UTC) failed two scripts:
- `qa/gtfs-local-snapshot-fixture-freshness.mjs`: `sydney: GTFS snapshot calendar coverage (20240915..20261220) does not include today (20261221)`
- `qa/sydney-dogfood-gate.mjs`: same error via `assertSnapshotNotStaleTodayOrSkip`.
Any PR's `web-qa` that runs these gates will fail the same way until fixed.

## Production check
Not a production outage: the 21 Dec 06:19 UTC `prod-sweep` was green, and the 20 Dec refresh run
(50608296592) republished the sydney blob covering 20261215..20270614. Only the checked-in offline fixture
`qa/fixtures/gtfs-snapshots/sydney/calendar.txt` is stale (all rows end 20261220). Same date-bomb class as
docs/jim-brief-local-gtfs-fixture-date-bomb.md; the 21-day WARNING it added was evidently not acted on.

## Required changes
1. Regenerate the Sydney fixture with `scripts/extract-gtfs-calendar-fixture.mjs sydney <zip> --source=<provenance>`
   from real data: the published blob `gtfs/sydney.zip` (public Vercel Blob URL printed in the refresh run log /
   `gtfsFixtureBlobUrl("sydney")`) or a TfNSW zip. No `TFNSW_API_KEY` exists here, so use the blob. Check
   the README note: Sydney's fixture also holds hand-built trip rows for `sydney-direction-match*`; keep those
   working (the extractor must not clobber them — verify, and restore from git if it does).
2. Check the other six fixtures (brisbane, gold-coast, canberra, newcastle, malmo, uppsala) and refresh any
   ending within 30 days where real data is reachable; report the rest in the PR (needs-key = leave alone).
3. Propose (do not silently implement) a durable fix so this stops recurring, e.g. a scheduled job that opens a
   `fix/` PR with refreshed fixtures. Describe it in the PR body.
4. Do NOT hand-edit end dates, weaken `assertSnapshotNotStaleTodayOrSkip`, or skip the gates.

## Acceptance criteria
- `node qa/gtfs-local-snapshot-fixture-freshness.mjs`, `node qa/sydney-dogfood-gate.mjs`,
  `node qa/sydney-direction-match.mjs`, `node qa/sydney-direction-match-negative.mjs` pass.
- A mutation check: with the old `calendar.txt` restored, the freshness script goes red (it already does today).
- `node qa/run-all.mjs --smoke` passes (or any failure is shown to also fail on master for an unrelated reason).

## Process
Worktree; branch `fix/sydney-fixture-calendar-dec-2026`; commit this brief with the fix; PR linking it,
review requested from tdrevans-aus. Leave no background sleep/poll loops.
