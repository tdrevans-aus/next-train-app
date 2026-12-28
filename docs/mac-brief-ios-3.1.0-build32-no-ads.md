# Brief for the Mac session: iOS 3.1.0 (build 32), no ads, no tracking, no purchase

Written 28 Dec 2026 by the cloud controller session, which can't build iOS. Tim runs this on a Mac
he has remote access to. **Build, check and upload to TestFlight only.** Submitting for App Review
is Tim's decision, made after he has tried the TestFlight build.

## Why

Next Train is going non-commercial so its hosting can move to Vercel's free Hobby plan. PR #576
(merged 26 Dec, `e2c227c`) removed AdMob, ad consent, the "Remove ads" purchase and its StoreKit
file from every platform, and set iOS to `MARKETING_VERSION` **3.1.0** and
`CURRENT_PROJECT_VERSION` **32**. No iOS version has been released yet. 3.0.4 (29) was rejected
under Guideline 2.1 on 3 Oct 2026, because it declared tracking without ever asking (FB-68,
`docs/mac-brief-ios-3.0.4-build30-no-tracking.md`). Builds 30 and 31 followed, but none reached
the store. With 3.1.0 there are no ads, so there's nothing to track and no tracking prompt at all.

No code changes are expected. If the build needs one, stop and describe it, and don't fix it on
the Mac. The fix goes through a PR from the cloud session.

## What the Mac needs

- macOS with the **current Xcode** release. App Store Connect only accepts uploads built with a
  recent SDK, so if the upload is refused for the SDK version, update Xcode and rebuild.
- Admin rights to install tools, Node.js 24 (`nvm` or the installer), and Git.
- Signing: an Apple ID in Xcode → Settings → Accounts that belongs to Tim's developer team, so
  automatic signing can create or download the distribution certificate and profiles. That covers
  the app and the `NextTrainWidget` extension. Never export, print or copy certificates, private
  keys, passwords or tokens into the repo or the chat.
- Enough disk: about 30 GB free for Xcode and the derived data.

### If this runs in a macOS virtual machine (for example a Claude session's Mac VM)

Check these first, and stop and tell Tim if one fails:

1. `xcodebuild -version` reports the current Xcode, and `df -h ~` shows the free space above.
2. Signing. Apple ID sign-in can fail inside a macOS VM. Try Xcode → Settings → Accounts first.
   If it won't sign in, use an **App Store Connect API key** instead. Tim creates it in App Store
   Connect → Users and Access → Integrations (role: App Manager), then puts the `.p8` file on the VM
   himself, outside the repo (for example `~/.appstoreconnect/private_keys/`). He gives the session
   only the key ID and issuer ID. Then archive and upload with `xcodebuild archive ...
   -allowProvisioningUpdates -authenticationKeyPath <p8> -authenticationKeyID <id>
   -authenticationKeyIssuerID <issuer>`, and `xcodebuild -exportArchive` with an
   `ExportOptions.plist` whose `method` is `app-store-connect` and `destination` is `upload`. Never
   print, commit or copy the `.p8` contents. Delete it from the VM afterwards, and Tim revokes the
   key once the upload is done.
3. The VM can reach Apple's hosts (developer.apple.com, appstoreconnect.apple.com and the Swift
   package hosts on github.com). A failed package resolve or upload with a network error means the
   VM's network blocks them.
4. Simulator. It may not start in a VM. If it doesn't, skip step 6's simulator checks, say so in the
   report, and Tim does those checks on his own iPhone from the TestFlight build instead.

## Steps

1. Clone or pull `tdrevans-aus/next-train-app` and check out `master` at `e7d8902` or later.
   `git status` must be clean. If it isn't, stop and tell Tim.
2. Confirm the versions: `grep -E "MARKETING_VERSION|CURRENT_PROJECT_VERSION"
   ios/App/App.xcodeproj/project.pbxproj` shows 3.1.0 and 32 in every configuration, and
   `package.json` shows `"version": "3.1.0"`.
3. Install: `npm ci`, then `npm run cap:sync:ios`. If the sync changes any tracked file
   (`git status`), stop and show Tim the diff. It shouldn't, because CI and Mark checked it on Linux.
4. Checks before building (the two `grep -c` lines must print 0):
   - `grep -cE "GADApplicationIdentifier|SKAdNetwork|NSUserTracking" ios/App/App/Info.plist`
   - `grep -rcE "admob|GoogleMobileAds|native-purchases|NextTrainProducts" ios/App/CapApp-SPM/Package.swift`
   - `grep -A1 NSPrivacyTracking ios/App/App/PrivacyInfo.xcprivacy` shows `<false/>` for
     `NSPrivacyTracking` and an empty `<array/>` for `NSPrivacyTrackingDomains` (not a count; read it).
   - `node qa/no-ads-no-purchase-gate.mjs` passes (not a count).
5. Open `ios/App/App.xcodeproj` (`npx cap open ios`). Let Swift Package Manager resolve. Confirm
   the package list has no GoogleMobileAds, Google UserMessagingPlatform or purchases package.
6. Run on a simulator, and on a real iPhone if one is connected:
   - a fresh install shows **no** tracking prompt and no ad or empty banner space;
   - the Menu has no "Remove ads", "Restore" or "Privacy options";
   - a Perth board and a Sydney board load; location ("Near me") asks once and works;
   - adding the widget works;
   - About and Privacy say the app is free with no ads.
7. Product → Archive (Any iOS Device, Release). In the Organizer, run **Generate Privacy Report**
   and save it. It must show tracking **No** for the app and the widget. If a third-party SDK
   (for example Sentry) declares tracking domains, note it and tell Tim; don't edit vendor files.
8. **Distribute App → App Store Connect → Upload**, then wait until the build shows as processed in
   TestFlight. Add it to Tim's internal testing group. **Don't submit it for review.**

## App Store Connect (Tim, or the session with Tim watching)

These must be updated before 3.1.0 is submitted. The app was rejected over them last time.

- **App Privacy:** nothing used for tracking, no advertising data, no purchase history. Keep crash
  data, performance and other diagnostics (Sentry), "not linked to you". If coarse location is
  declared, keep it as "app functionality, not linked".
- **In-App Purchases:** if a "Remove ads" product exists, don't attach it to 3.1.0, and remove it
  from sale.
- **Age rating and "Contains ads"-style answers:** update anything that mentions ads.
- **Description and screenshots:** no banner and no "Remove ads". Use the wording in PR #576's
  description.
- **Review notes:** say plainly that 3.1.0 has no ads, no tracking, no purchases and no account,
  and that the location prompt is only for "Near me".

## Report back

Write `docs/mac-report-ios-3.1.0-build32.md` with the results of each step (pass or fail, with
the output of the step 4 checks), the Xcode version, the privacy report's tracking line, the
TestFlight build status, and anything unexpected. Open a PR with only that file, and never commit
to master. Leave no simulators, dev servers or background processes running.
