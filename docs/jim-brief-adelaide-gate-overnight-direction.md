# Brief: adelaide-dogfood-gate false red overnight (BEL trips on board but wrong direction)

tim-review: no
Filed by: prod-watcher, 10 Dec 2026. Mode: bug-fix / product mode (QA-script fix only; no provider change expected).

## Symptom
`qa-nightly` run 48591697376 (2026-12-10 16:21 UTC = ~02:51 Adelaide local, inside the overnight no-service window) failed in `qa/adelaide-dogfood-gate.mjs`:

> Goodwood towards "Adelaide Railway Station (Belair line)" must return a non-null next train ... 2 live Belair-line trip(s) exist on Goodwood's board right now

The two prior nightly runs (daytime Adelaide) and all prod-sweep runs since 8 Dec are green, so this looks time-of-day dependent.

## Evidence / suspected cause
`assertLegacyNextTrainOrNoService` (qa/adelaide-dogfood-gate.mjs ~L160-185) decides "a real trip exists, so null next is a matching bug" by counting board trips whose `routeShortName === "BEL"` — regardless of direction or whether they are still departable. At ~02:51 the board can hold BEL trips that are outbound (toward Belair) or otherwise not city-bound/departable within the lookahead, so the gate reports a #439 regression that is not one. An earlier fix (branch jim/adelaide-gate-overnight, Sep 2026) handled the zero-trip case only.

Production could not be curled from the watcher environment (host not allowed), so the production impact is unconfirmed; prod-sweep has been green for 3 consecutive runs.

## Required changes
1. Make the "real trip exists" check direction-aware: count only BEL trips that are city-bound (destination resolves to Adelaide Railway Station by raw destination text/headsign, NOT via tripMatchesMarketingChip/isTerminatingAtStation) and not departed/past. If none, log the existing skipLiveLine overnight message and return.
2. Do not loosen any threshold, limit or timeout. Keep the hard assertion when a genuine city-bound BEL trip is on the board (the #439 mutation must still go red).
3. Add a deterministic case (stubbed board, no network) to the gate or a small new script: (a) board with only outbound BEL trips + next === null => skip, not fail; (b) board with a city-bound BEL trip + next === null => fail.

## Acceptance criteria
- `node qa/adelaide-dogfood-gate.mjs` passes, and the new stubbed case (a) passes while case (b) asserts a failure.
- The new/updated check goes red if the direction filter is removed (mutation).
- `node qa/run-all.mjs --smoke` passes (timeout 600000, foreground).
- No change to lib/providers/adelaide.js unless investigation shows a genuine matching bug; if one is found, say so in the PR and keep the fix minimal.
