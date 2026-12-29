# Jim brief: location prompt test crashes during teardown

Mode: bug-fix / product (CLAUDE.md "Bug-fix lane"). `tim-review: no`. No lane lock needed.

## Symptom

`qa/geo-first-launch-permission-prompt.mjs` (added by PR 579) exits 1 intermittently although no
assertion fails. The app behaviour it covers is fine: on 29 Dec 2026 all three permission choices
passed on a real Galaxy S24+ with the prompt open 36+ s.

## Evidence

- QA nightly run 52487567757 (29 Dec 2026, commit 6f605511): 259 PASS, 1 FAIL. The script printed
  `PASS geo-first-launch-permission-prompt`, then died on an unhandled rejection at line 163:34
  (`route.fetch`). Playwright's own hint: "Consider awaiting
  `await page.unrouteAll({ behavior: 'ignoreErrors' })`".
- Local, Windows, Node 24.12.0, two runs one after the other: run 1 exit 0; run 2 exit 1 with the
  rejection at line 164:18 (`route.fulfill`) and no PASS line, so it can also strike mid-run.

## Suspected cause

The `context.route` handler (about lines 160-165) awaits `route.fetch` then `route.fulfill`. Each
scenario ends with `await context.close()` (about lines 241-405) while an API request can still be
in the handler, so the pending call rejects with nobody catching it. Confirm this before fixing.

## Acceptance criteria

1. In-flight routed requests no longer crash the script when a scenario's context closes, both
   between scenarios and at the end, including when a scenario fails part-way.
2. Only teardown errors are ignored. A `route.fetch` or `route.fulfill` failure while a scenario is
   still running must still surface; no process-wide `unhandledRejection` handler, no blanket
   catch, no retry entry in `run-all.mjs`.
3. No assertion, scenario or wait is removed, shortened or weakened.
4. The race is proven deterministically, not just by luck: temporarily delay the handler so a
   request is certainly in flight at close, show the old code exits 1 and the new code exits 0,
   and put both results in the PR description. Do not commit the delay.
5. The unmodified script passes 5 times out of 5. It takes about 47 s a run; parallel runs are fine
   if each has its own port (set both `PORT` and `QA_BASE`), at most 2 at once.
6. The diff touches only this script and this brief. If other QA scripts share the pattern, list
   them in the PR; don't change them.

## Checks

The script above, then `node qa/run-all.mjs --smoke`.
