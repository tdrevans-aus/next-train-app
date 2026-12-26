/**
 * Layout regression: a long Near me board (many directions) must scroll all the way to its
 * last rows, with nothing clipped below the scroll area.
 *
 * Usage: node qa/nearby-long-board-scroll.mjs
 */
import { chromium } from "playwright";

import { BASE } from "./helpers/dev-server.mjs";
const VIEWPORT = { width: 390, height: 844 };
const TOLERANCE_PX = 1;
const MANY_DIRECTIONS = [
  "Byford",
  "Claremont",
  "Ellenbrook",
  "Fremantle",
  "High Wycombe",
  "Mandurah",
  "Midland",
  "Yanchep",
  "Armadale",
  "Perth",
];

async function seedManyDirectionNearby(page) {
  await page.evaluate((directions) => {
    const app = document.querySelector(".app");
    app?.classList.add("nearby-mode");

    const directionsSection = document.getElementById("nearby-directions");
    const list = document.getElementById("nearby-directions-list");
    if (!directionsSection || !list) {
      return;
    }

    directionsSection.hidden = false;
    list.innerHTML = "";
    for (const direction of directions) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      button.className = "nearby-direction-row";
      button.textContent = `to ${direction} · 2 min · Pl 7`;
      item.appendChild(button);
      list.appendChild(item);
    }

    const following = document.getElementById("following-section");
    const followingNext = document.getElementById("following-next");
    if (following) {
      following.hidden = false;
    }
    if (followingNext) {
      followingNext.textContent = "18:07";
    }

    const upcoming = document.getElementById("upcoming-departures");
    const upcomingList = document.getElementById("upcoming-departures-list");
    if (upcoming && upcomingList) {
      upcoming.hidden = false;
      upcomingList.innerHTML = "";
      for (let i = 0; i < 8; i += 1) {
        const item = document.createElement("li");
        item.className = "upcoming-departures-item";
        item.innerHTML =
          '<span class="upcoming-departures-time">18:0' +
          i +
          '</span><span class="upcoming-departures-meta">Pl 2 · On time</span>';
        upcomingList.appendChild(item);
      }
    }

    const updated = document.getElementById("updated");
    if (updated) {
      updated.textContent = "Updated 1 min ago";
    }

    const leaveCard = document.getElementById("leave-card");
    if (leaveCard) {
      leaveCard.hidden = true;
    }
  }, MANY_DIRECTIONS);
}

async function auditBottomContent(page) {
  return page.evaluate(({ tolerance }) => {
    const appBody = document.querySelector(".app-body");
    if (!appBody) {
      return { ok: false, error: "missing .app-body" };
    }

    appBody.scrollTop = appBody.scrollHeight;
    const limit = Math.min(appBody.getBoundingClientRect().bottom, window.innerHeight);
    const targets = [
      { id: "upcoming-departures-list", label: "Upcoming departures" },
      { id: "following-next", label: "Then row" },
      { id: "updated", label: "Updated line" },
      { id: "detail-strip", label: "Platform/status strip" },
    ];

    const issues = [];
    let checked = 0;
    for (const target of targets) {
      const el = document.getElementById(target.id);
      if (!el || el.hidden) {
        continue;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) {
        continue;
      }
      checked += 1;
      if (rect.bottom > limit + tolerance) {
        issues.push({ label: target.label, overflowBottom: Math.round(rect.bottom - limit) });
      }
    }

    return {
      ok: checked > 0 && issues.length === 0,
      checked,
      issues,
      scrollHeight: appBody.scrollHeight,
      clientHeight: appBody.clientHeight,
    };
  }, { tolerance: TOLERANCE_PX });
}

async function run() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.setViewportSize(VIEWPORT);

  await page.goto(`${BASE}/?reset=1&test=1&fixture=normal`);
  await page.waitForTimeout(1500);

  await seedManyDirectionNearby(page);
  await page.waitForTimeout(200);

  const result = await auditBottomContent(page);
  await browser.close();

  if (!result.ok) {
    console.error("FAIL nearby-long-board-scroll");
    console.error(JSON.stringify(result, null, 2));
    process.exit(1);
  }

  console.log("PASS nearby-long-board-scroll");
  console.log(
    `  ${MANY_DIRECTIONS.length} directions; ${result.checked} bottom rows reachable ` +
      `(scroll ${result.scrollHeight}px in ${result.clientHeight}px)`
  );
  process.exit(0);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
