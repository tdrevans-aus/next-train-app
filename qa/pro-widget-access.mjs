/**
 * Widget stays free — no Pro trial lock, nothing to buy, and the pre-3.1.0 ad-free
 * entitlement cache is removed on startup.
 * Usage: node qa/pro-widget-access.mjs
 */
import { chromium } from "playwright";

import { BASE } from "./helpers/dev-server.mjs";

async function run() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.addInitScript(() => {
    localStorage.setItem("nextTrainAdFreeCache", "1");
  });
  await page.goto(`${BASE}/?test=1&fixture=normal`);
  await page.waitForTimeout(2000);

  const fresh = await page.evaluate(() => ({
    proGone: typeof window.NextTrainPro === "undefined",
    purchaseApiGone: typeof window.NextTrainAdFree === "undefined",
    purchaseUiGone: !document.querySelector("#menu-ad-free-section, #ad-free-dialog, #ad-container"),
    oldCacheRemoved: localStorage.getItem("nextTrainAdFreeCache") === null,
    scriptHelpers: typeof window.NextTrainScripts?.loadScriptOnce === "function",
  }));

  await browser.close();

  const ok = Object.values(fresh).every(Boolean);

  console.log(JSON.stringify(fresh, null, 2));
  console.log(ok ? "\nPASS  widget free / nothing to buy\n" : "\nFAIL  widget free check\n");
  process.exit(ok ? 0 : 1);
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
