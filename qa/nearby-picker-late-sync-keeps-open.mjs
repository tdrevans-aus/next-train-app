/**
 * Near-me manual station picker: the Near-me flow's late programmatic value
 * sync (ensureNearbyStationOptions -> setStationComboboxValue) must not
 * swallow the rider's first tap nor close an open list. Before the fix the
 * silent sync went through selectStation() -> closeList() +
 * markPickerJustClosed(), arming a 350ms re-open suppression window
 * (nightly flake in nearby-manual-station-no-location,
 * docs/jim-brief-nearby-manual-station-nightly.md).
 *
 * Deterministic: fire the late sync by hand, then tap.
 * Usage: node qa/nearby-picker-late-sync-keeps-open.mjs
 */
import { chromium } from "playwright";
import { BASE } from "./helpers/dev-server.mjs";

async function run() {
  const browser = await chromium.launch({ headless: true });
  const page = await (await browser.newContext()).newPage();

  await page.addInitScript(() => {
    navigator.geolocation.getCurrentPosition = (_s, error) => {
      error?.({ code: 1, message: "User denied Geolocation" });
    };
    navigator.geolocation.watchPosition = (_s, error) => {
      error?.({ code: 1, message: "User denied Geolocation" });
      return 0;
    };
  });

  await page.goto(`${BASE}/?reset=1&fixture=normal`);
  await page.waitForTimeout(2000);
  await page.evaluate(() => {
    localStorage.setItem("nextTrainOnboardingDone", "1");
    document.getElementById("onboarding-coach")?.remove();
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2500);

  await page.locator("#nearby-btn").click();
  await page.waitForFunction(
    () => document.getElementById("nearby-fallback")?.hidden === false,
    null,
    { timeout: 20000 }
  );

  // Let any real settle finish, then let the 350ms window lapse.
  await page.waitForTimeout(1000);

  // Late Near-me settle (ensureNearbyStationOptions -> silent value sync)
  // landing right before the rider's first tap. Before the fix this armed the
  // picker's re-open suppression window and the tap was swallowed.
  await page.evaluate(() => {
    const combobox = window.nextTrainStationCombobox.getNearbyCombobox();
    window.nextTrainStationCombobox.setStationComboboxValue(combobox, "");
  });
  await page.locator("#nearby-station-input").click();
  const openedOnFirstTap = await page
    .waitForFunction(
      () => document.getElementById("nearby-station-input")?.getAttribute("aria-expanded") === "true",
      null,
      { timeout: 1500 }
    )
    .then(() => true)
    .catch(() => false);

  // And a silent sync while the list is open must not close it.
  await page.evaluate(() => {
    const combobox = window.nextTrainStationCombobox.getNearbyCombobox();
    window.nextTrainStationCombobox.setStationComboboxValue(combobox, "");
  });
  await page.waitForTimeout(300);

  const state = await page.evaluate(() => ({
    openedOnFirstTap: null,
    expanded: document.getElementById("nearby-station-input")?.getAttribute("aria-expanded"),
    listHidden: document.getElementById("nearby-station-listbox")?.hidden,
  }));
  state.openedOnFirstTap = openedOnFirstTap;

  await browser.close();

  if (!state.openedOnFirstTap || state.expanded !== "true" || state.listHidden) {
    console.error("FAIL nearby-picker-late-sync-keeps-open: silent sync swallowed the first tap or closed the open list", state);
    process.exit(1);
  }
  console.log("PASS nearby-picker-late-sync-keeps-open");
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
