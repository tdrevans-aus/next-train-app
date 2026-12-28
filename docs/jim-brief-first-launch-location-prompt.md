# Jim brief: first launch shows a location error while the permission prompt is open

Mode: bug-fix / product (CLAUDE.md "Bug-fix lane"). tim-review: no (Tim approved the fix, 28 Dec 2026).
Blocks the 3.1.0 Android upload. Do not bump the version.

## Symptom
Fresh install of Android 3.1.0 (30) on a Galaxy S24+. On first launch Near me showed a location
error. Tapping Near me afterwards loaded normally.

## Evidence
- Phone log, 28 Dec 2026: app opened 19:33:49, permission prompt 19:33:50, app back in front
  19:34:26. The prompt was up about 36 s.
- `ensureLocationPermission()` in `web-sources/geo-native.mjs` races `requestPermissions()` against a
  15 s timer. When the timer wins, status is still `prompt`, so it returns `{ granted: false }` and
  callers go on to `getCurrentPosition()`.
- `getCurrentPosition()` calls `ensureLocationPermission()` again, so a second request can be issued
  while the first prompt is still open. Position attempts then fail and Near me paints an error.
- The 15 s timer was already in 3.0.4 (8547dda9).
- This is inferred from timings and code. The app's own error text was not captured and the bug has
  not been reproduced in a test. Reproduce it first; if the cause is different, fix the real one and
  say so in the PR.

## Suspected files
- `web-sources/geo-native.mjs`: `ensureLocationPermission`, `getCurrentPosition`
- `public/nearby-mode.js`: `enterNearbyMode` (cached and no-cache paths), `locateNearbyInBackground`,
  `refreshNearbyOnForeground` (closing the prompt can fire a foreground refresh)
- `public/app.js`: `getAppGeolocationPosition`, and the `resetLocationPermissionCache` call near 8780
- `public/city-session.js`: the region hint, which also asks for a position on open
- `public/geo-bundle.js` is generated: rebuild with `npm run build:geo` and commit it

## Acceptance criteria
1. While the system prompt is unanswered, however long that takes, no location error is shown and no
   native position request is issued.
2. Only one native `requestPermissions` call is outstanding at a time, across all callers.
3. When the rider allows location after a long wait (test at least 20 s), Near me finds the station
   and shows its board without another tap.
4. When the rider denies, the existing permission help message and station picker appear promptly.
5. "Don't wait" still works while the prompt is open. If the rider picks a station manually, a later
   Allow must not replace it.
6. If the plugin's request promise never settles but permission has been answered (for example the
   app returned to the foreground), Near me must recover rather than show "Locating..." forever.
   This is presumably what the 15 s timer was for, so do not just delete it.
7. Permission already granted: no added delay. iOS shares this code and must behave correctly too.
   #450's rule stands: never use `navigator.geolocation` in the native shell.
8. No copy changes and no unrelated refactoring.

## QA
- New script `qa/geo-first-launch-permission-prompt.mjs`, registered in `qa/run-all.mjs` so smoke
  runs it. Stub the native shell as `qa/geo-native-android-fast-fix.mjs` does. Cover criteria 1 to 6
  on Android, and 1 to 4 on iOS. It must fail on the unfixed code; paste that failing output in the PR.
  Use a fake clock or run scenarios in parallel pages so it finishes in about a minute, while still
  covering a wait longer than 15 s.
- Must also pass: `qa/geo-native-android-fast-fix.mjs`, `qa/geo-native-shell.mjs`, and
  `node qa/run-all.mjs --smoke`.

## Delivery
- Branch from `origin/master`, copy this brief into the PR, commit, push, open a PR that links it.
- Do not commit regenerated `public/city-directions/*` or `public/city-manifest.seed.*`.
- Do not merge. Do not touch the connected phone, the signing setup or Google Play.
- Dev servers: set `PORT` to a free port and `QA_BASE` to match. Never stop a process you did not start.
- Leave no background sleep/poll loops or servers running.

## Round 2 (28 Dec 2026): Mark failed PR #579 at 3521f112
Read Mark's note first: https://github.com/tdrevans-aus/next-train-app/pull/579#issuecomment-8149697639

Continue on the same PR and branch. Keep what works for a true first launch.

**B1.** When Approximate was granted earlier, `permissionAnswered()` counts that old grant as an answer
to the new prompt. The error appears about 3 s in, behind the open "change to precise" prompt, and a
second tap issues an overlapping request.
**B2.** With coarse granted, a request that ends with `location` still `prompt` gave a position on
master and now gives an error.

**Scope added:** Approximate-only riders on Android are always told location permission is needed,
because `permissionGranted()` reads only `location`. That is the same rider-facing symptom and the
same function, so fix it here instead of in a separate brief.

### Extra acceptance criteria
9. Android, `coarseLocation` granted and `location` not granted (`prompt`, `prompt-with-rationale` or
   `denied`): Near me finds a station from the approximate position. No permission error, and no
   unasked "change to precise" prompt on open, resume, relocate or a Near me tap.
10. With approximate-only permission, no high-accuracy native request is issued by any caller,
    including `forceFresh` and the low-then-high retry. Check in the installed plugin source which
    options trigger a permission request, and cite the lines in the PR.
11. On first launch, choosing Approximate after a wait of more than 30 s loads the board with no tap.
12. A permission state that already existed before a request never counts as the answer to it.
13. Criteria 1 to 8 still hold. Neither granted still shows the help message, and Precise riders keep
    high-accuracy behaviour.
14. If the plugin never settles and permission state never changes, a later Near me tap must still be
    able to recover once the prompt is gone, without overlapping a prompt that is still open. If that
    cannot be told apart reliably, explain why in the PR and choose the option that never shows a
    false error.

### Extra QA
- Extend `qa/geo-first-launch-permission-prompt.mjs` so `coarseLocation` and `location` vary
  independently, covering 9 to 12 and Mark's table in 4a. Show the new cases failing on 3521f112.
- Re-run the scripts named above and `node qa/run-all.mjs --smoke`.
