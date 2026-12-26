# Jim brief: remove all ads and the ad-free purchase (Next Train becomes non-commercial)

**Mode: bug-fix / product mode** (CLAUDE.md "Bug-fix lane"). This brief authorises shared UI
(`public/`, `web-sources/`), native projects (`android/`, `ios/`), `package.json` and its lockfile,
`patches/`, `scripts/`, `qa/`, `store-assets/` text files, `config/` and docs. Lane lock: not
required, because no city adapter is touched.

**tim-review: yes.** This changes copy, the Menu and what the apps ship. Open the PR, but never merge
it. Tim decides.

## Why

Tim is moving Vercel from Pro (about A$400 a year) to the free Hobby plan. Vercel's terms say Hobby
is "only for your personal or non-commercial use", and Next Train earns nothing. So it stops being
commercial: **no ads anywhere, and no purchase anywhere**. Today:

- **Ads (AdMob)** run in the Android and iOS apps: `@capacitor-community/admob` plus
  `patches/@capacitor-community+admob+8.0.0.patch`, `web-sources/ads-native.mjs` →
  `public/ads-bundle.js`, `public/ads.js`, `public/styles/ads.css`,
  `public/static-page-ad-padding.js`, EU consent handling (`docs/jim-brief-eu-ad-consent.md`), and
  `public/app-ads.txt`.
- **The "Remove ads" purchase** (A$7.99 one-time, `docs/ad-free-purchase.md`) is **Android only**.
  iOS removed it in September (`docs/jim-brief-ios-remove-ad-free-purchase.md`, `qa/ios-no-ad-free.mjs`).
  Code: `@capgo/native-purchases`, `web-sources/ad-free-native.mjs` → `public/ad-free-bundle.js`,
  `public/ad-free-purchase.js`, the Menu's "Remove ads / Restore" entries, and
  `ios/App/NextTrainProducts.storekit`.
- Files that reference either, outside `docs/` (from `git grep`, 26 Dec):
  - Root and config: `README.md`, `TESTING.md`, `package.json`, `config/site-config.example.json`,
    `scripts/setup-mac.mjs`.
  - Android: `android/app/capacitor.build.gradle`, `android/app/src/main/AndroidManifest.xml`,
    `android/app/src/main/res/values/strings.xml`, `android/capacitor.settings.gradle`.
  - iOS: `ios/App/CapApp-SPM/Package.swift`, `ios/App/NextTrainProducts.storekit`.
  - Web: `public/{about.html,ad-free-purchase.js,ads.js,app.js,index.html,privacy.html,site-config.json,static-page-ad-padding.js,template-wizard.js,widget.js}`,
    `public/styles/{ads.css,base.css}`.
  - Web sources: `web-sources/{ad-free-native,ads-native,analytics-native}.mjs`.
  - Store assets: `store-assets/{README.md,captions.md,capture-frames.mjs,frames/README-capture-2026-09-13.md}`.
  - QA: `qa/{ad-consent-gate,ads-init-after-deferred-load,bundle-freshness,check-ios-test-setup,nearby-content-above-ad,pre-upload-check,pro-widget-access,remove-ads-check,ios-no-ad-free,security-headers-gate,run-all}.mjs`,
    `qa/helpers/native-ad-sim.mjs`.

Check the list yourself; it's a starting point, not a boundary.

## What to build

1. **No ads, on any platform.** Remove the AdMob plugin and its patch, the ads bundle and its build
   script, ad styles, layout padding reserved for banners, ad consent prompts and their storage, and
   `public/app-ads.txt`. On Android, remove AdMob's `APPLICATION_ID` meta-data and make sure the
   merged manifest no longer declares `com.google.android.gms.permission.AD_ID`. If a dependency
   still adds it, remove it with `tools:node="remove"`. On iOS, remove
   `GADApplicationIdentifier`, `SKAdNetworkItems` and any App Tracking Transparency prompt or usage
   string from `Info.plist`, if present. Remove AdMob domains from the CSP (`vercel.json` headers and
   any `<meta>` CSP) and check `qa/security-headers-gate.mjs` still describes the real policy.
2. **No purchase.** Remove `@capgo/native-purchases`, the ad-free bundle and its build script,
   `public/ad-free-purchase.js`, the Menu's "Remove ads" and "Restore" entries, all price and "You're
   ad-free" copy, and `ios/App/NextTrainProducts.storekit`. Remove cached-entitlement keys
   (for example `nextTrainAdFreeCache`) on startup, so no stale state is left. Widgets stay free, as
   today; keep `qa/pro-widget-access.mjs`'s "widget is free" checks and drop its purchase parts.
3. **Analytics.** Read `web-sources/analytics-native.mjs`. Report what it collects and whether it
   uses the advertising ID or anything ads-related. Remove only the ads-related parts. Don't remove
   analytics or Sentry crash reporting in this PR; that's a separate decision for Tim.
4. **Copy.** Update `public/about.html`, `public/privacy.html` and the in-app Help and Menu, so
   nothing mentions ads, consent for ads, advertising partners or purchases. Say plainly that the
   app is free and has no ads. Keep it short and in Australian English, with no em-dashes. Put every
   changed sentence in the PR description, before and after, for Tim to approve.
5. **Native sync.** Run `npm run cap:sync` and `npm run cap:sync:ios` if they work on Linux, so the
   generated Gradle and SwiftPM files drop the plugins. If either needs a Mac or the Android SDK, say
   so in the PR, and list the exact commands Tim runs on his Mac before building.
6. **Versions.** Bump the app to 3.1.0: `package.json` (and lockfile), Android `versionName "3.1.0"`
   with `versionCode` 30, and iOS `MARKETING_VERSION` 3.1.0 with `CURRENT_PROJECT_VERSION` 32.
7. **QA.** Delete gates that only test ads or the purchase. Rewrite gates that test something else
   and merely touch ads (for example `nearby-content-above-ad` becomes a layout check, and
   `bundle-freshness` drops the two bundles). Unregister deleted gates in `qa/run-all.mjs`. Add
   `qa/no-ads-no-purchase-gate.mjs` (offline). It fails if any shipped file (`public/`, Android
   manifest and resources, iOS `Info.plist`, `package.json` dependencies) references AdMob, Google
   Mobile Ads, `native-purchases`, StoreKit products, `app-ads.txt`, or an ad or purchase string in
   the Menu.
8. **Docs.** Mark `docs/ad-free-purchase.md` and the ad-consent docs as retired (a short header
   note, no rewrite). Leave the business plan alone.

## Decisions for Tim (put these at the top of the PR description)

- **People who already bought "Remove ads" on Android.** Default in this PR: say nothing in the app.
  They lose nothing, because nobody sees ads now. Tim may want a one-line thank-you in About, or a
  refund policy; if so, that's a follow-up.
- **Every copy change**, listed before and after.
- **The analytics finding** from item 3.

## Tim's steps after merge (list them in the PR)

- Build and upload Android 3.1.0 (30) and iOS 3.1.0 (32). On Google Play, turn off "Contains ads",
  update the Data safety form (no advertising ID, no purchases), and deactivate the in-app product.
  On the App Store, update App Privacy so nothing is linked to advertising or tracking.
- Refresh store screenshots that show an ad banner or the "Remove ads" item.
- In AdMob, leave the apps alone until 3.1.0 is the version most users have, then remove them.

## Acceptance criteria

- `qa/no-ads-no-purchase-gate.mjs` passes, and goes red if an AdMob reference, the purchase plugin
  or a "Remove ads" Menu entry is put back (mutation check, reported in the PR).
- `node qa/run-all.mjs --smoke` passes. If `honest-empty-state` fails, re-run it on its own once
  (known flake). The Adelaide and Boston dogfood gates can't reach their hosts from this session, so
  report them as pre-existing if they fail. Smoke-tier gates that you delete must be gone from
  `run-all.mjs`, not skipped.
- The web app runs: open it with the dev server and Playwright, open the Menu, and attach one
  screenshot of the Menu and one of a board to the PR (for example via the PR body as an image link
  to a commit on the branch, or describe them if that isn't possible). Neither shows an ad slot or a
  purchase entry.
- No city adapter, provider or API response change.
- Keep `qa/prod-sweep-state.json` unchanged.

## How to run

Start a new branch `jim/remove-ads-and-purchase` from `origin/master`. Commit in logical steps (ads,
purchase, copy, QA, versions), push, and open one PR against `master` (via `gh api`, REST only) that
links this brief and starts with the decisions for Tim. Leave no background sleep, poll loops or
dev servers running.
