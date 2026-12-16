# Jim brief: nearby-manual-station-no-location red in qa-nightly

**For:** Jim (bug-fix / product mode)
**From:** prod-watcher (scheduled), 1 Dec 2026
**tim-review:** no (QA helper / test-robustness unless the fix proves a real UI bug; if it needs copy/IA change, stop and say so in the PR)
**Slug:** nearby-manual-station-nightly

## Symptom
`qa-nightly` (web-full) failed on 2026-11-30 (run 46405650272) and 2026-11-26 (run 45801483184) with the same failure; 2026-11-29 failed on a different script (`journeys-after-nearby-pin.mjs`: "target pin did not show pressed") — likely related Near-me timing, check but one root cause only unless shared.

```
nearby-manual-station-no-location.mjs (exit 1):
locator.waitFor: Timeout 20000ms exceeded.
  waiting for locator('#nearby-station-listbox .station-combobox-search') to be visible
  44 x locator resolved to hidden <li role="option" class="station-combobox-search">Search stations</li>
  at openStationSearch (qa/helpers/station-combobox.mjs:45)
  at pickStationCombobox (qa/helpers/station-combobox.mjs:77)
  at run (qa/nearby-manual-station-no-location.mjs:50)
```
Passes on other nights (e.g. 28 Nov, 27 Nov), so it is intermittent. Not a production outage (prod-sweep green).

## Evidence / suspect files
- `qa/helpers/station-combobox.mjs` `openStationSearch`: after click + Enter, falls back to waiting for the `.station-combobox-search` row to become visible; it stays `hidden` the whole 20 s, so the nearby picker's dropdown never opened (or opened then closed — see `markPickerJustClosed` re-open suppression in `public/station-combobox.js`, row created ~L547).
- `qa/nearby-manual-station-no-location.mjs` L35-50: waits for `#nearby-fallback` visible, or the picker present and `#nearby-directions` not hidden, then immediately picks. The picker may be re-rendered by the late geolocation-denied/fallback path (recent Near-me changes: #561 race of fresh fix vs recent fix, Android) after the helper clicked it.
- `journeys-after-nearby-pin.mjs:97` shows the same Near-me async-settle family.

## Required changes
1. Reproduce locally: run `node qa/nearby-manual-station-no-location.mjs` in a loop (~20x, and with `QA_NO_RETRY=1`; consider CPU throttling) to get the failure.
2. Determine whether the cause is (a) a real app bug (dropdown fails to open / closes itself when the Near-me fallback settles) — fix it in `public/`; or (b) a test race — make the test wait for the Near-me flow to be settled (observable state, e.g. fallback visible and no pending locate), and make `openStationSearch` retry the open (re-click/Enter until the dropdown is open) rather than waiting 20 s on a closed list.
3. Do NOT raise timeouts or loosen assertions to hide it.
4. If cheap and clearly the same cause, apply the same settle-wait to `journeys-after-nearby-pin.mjs`; otherwise note it in the PR.

## Acceptance criteria
- `nearby-manual-station-no-location.mjs` passes 20/20 consecutive local runs.
- A new or updated QA script/check that goes red without the fix (e.g. a deterministic test that delays the geolocation-denied fallback so the picker re-renders after the helper's first click, which fails on current master). Mark will run the mutation check against it.
- `node qa/run-all.mjs --smoke` passes (timeout 600000, foreground, no background poll loops).
- No thresholds/timeouts increased.

## Process
Branch `fix/nearby-manual-station-nightly`, commit this brief with the fix, open a PR linking the brief, request review from tdrevans-aus. Never merge.
