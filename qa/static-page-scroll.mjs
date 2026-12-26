/**
 * Layout regression: About / Privacy static pages must scroll down to their last sections.
 * Usage: node qa/static-page-scroll.mjs
 */
import { chromium } from "playwright";

import { BASE } from "./helpers/dev-server.mjs";
const VIEWPORT = { width: 390, height: 844 };

const STATIC_PAGES = [
  {
    name: "about",
    path: "/about.html",
    targets: [
      { selector: "h2", text: "Free, with no ads", label: "No-ads section heading" },
      { selector: ".page-links", label: "Privacy link row" },
    ],
  },
  {
    name: "privacy",
    path: "/privacy.html",
    targets: [
      { selector: "h2", text: "Disclaimer", label: "Disclaimer heading" },
      { selector: "h2", text: "Contact", label: "Contact heading" },
    ],
  },
];

async function auditStaticPage(page, targets) {
  return page.evaluate((pageTargets) => {
    if (!document.querySelector("main.page")) {
      return { ok: false, error: "missing main.page" };
    }

    const issues = [];
    for (const target of pageTargets) {
      const el = target.text
        ? [...document.querySelectorAll(target.selector)].find(
            (node) => node.textContent?.trim() === target.text
          )
        : document.querySelector(target.selector);

      if (!el || el.hidden) {
        issues.push({ label: target.label, error: "element missing" });
        continue;
      }

      el.scrollIntoView({ block: "end" });
      const rect = el.getBoundingClientRect();
      if (rect.height < 1 || rect.top < -1 || rect.bottom > window.innerHeight + 1) {
        issues.push({ label: target.label, error: "not reachable by scrolling" });
      }
    }

    return { ok: issues.length === 0, issues };
  }, targets);
}

async function run() {
  const browser = await chromium.launch({ headless: true });
  const failed = [];

  for (const pageConfig of STATIC_PAGES) {
    const page = await browser.newPage();
    await page.setViewportSize(VIEWPORT);
    await page.goto(`${BASE}${pageConfig.path}`);
    await page.waitForTimeout(500);
    const result = await auditStaticPage(page, pageConfig.targets);
    if (!result.ok) {
      failed.push(`${pageConfig.name}: ${result.error ?? JSON.stringify(result.issues)}`);
    }
    await page.close();
  }

  await browser.close();

  if (failed.length) {
    console.error("FAIL static-page-scroll");
    for (const failure of failed) {
      console.error(`  ${failure}`);
    }
    process.exit(1);
  }

  console.log("PASS static-page-scroll");
  process.exit(0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
