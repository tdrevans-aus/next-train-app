/**
 * docs/jim-brief-first-launch-location-prompt.md — first launch, system location prompt open.
 *
 * ensureLocationPermission() raced requestPermissions() against a 15 s timer. A rider who took
 * longer to answer had a position request (and so a second permission request) issued under the
 * open prompt, and Near me painted a location error.
 *
 * Stubs a native Capacitor shell with a permission prompt the script answers itself. On Android
 * the stub does what the real stack does with a second permission request while one is open
 * (Capacitor's FIFO permission-call queue gets an empty result): the OLDEST waiting call is
 * settled at once with the permission still ungranted. getCurrentPosition without permission
 * requests permission itself, as GeolocationPlugin.kt does.
 *
 * Scenarios run in parallel pages, each a fresh install (empty storage):
 *   1-3 (android, ios) 36 s unanswered prompt: no error, no native position request, one
 *       requestPermissions call across every caller; Allow then paints Warwick and its board.
 *   4   (android, ios) Don't allow: help message and station picker promptly.
 *   5   (android) Don't wait, pick a station, Allow later: the pick stays.
 *   6   (android) the plugin promise never settles: granted, denied, first-time denial.
 *   7   (android) permission already granted: station at once, no requestPermissions.
 *   9-10 (android) approximate already granted (location prompt, prompt-with-rationale, denied):
 *       station from the approximate fix, no requestPermissions, no high-accuracy request from
 *       any caller or retry.
 *   11  (android) first launch, Approximate chosen after 36 s (or with a silent plugin).
 *   12  (android) a prompt-with-rationale that predates the request is not an answer.
 *   13  (android) Precise keeps high accuracy.
 *   14  (android) prompt dismissed, plugin silent, nothing changed: a real Near me tap asks
 *       again; nothing else does.
 *
 * The stub keeps coarseLocation and location apart, as Android 12+ does: a request made with
 * only coarse granted opens the "change to precise" prompt, and so does a high-accuracy
 * getCurrentPosition.
 *
 * Usage: node qa/geo-first-launch-permission-prompt.mjs
 */
import { chromium } from "playwright";
import { ensureDevServer, stopDevServer, BASE } from "./helpers/dev-server.mjs";

const WARWICK = { latitude: -31.8448271, longitude: 115.7963953 };
// The prompt was up about 36 s on the phone. The old code needed two 15 s timeouts before the
// error painted, so a shorter wait does not reproduce it.
const UNANSWERED_MS = 36_000;
// Generous: several pages boot cold against one dev server.
const BOOT_MS = 30_000;
const ERROR_COPY =
  "Location permission is needed|Location is off|your location in time|Location services are off";
const HELP_COPY = { android: "Location permission is needed", ios: "Location is off for this visit" };

function stubShell({ platform, coords, initialPermission, initialCoarse, errorCopy }) {
  const geo = {
    location: initialPermission,
    coarse: initialCoarse,
    waiting: [], // native calls waiting on the prompt, oldest first
    requestCalls: 0,
    positionCalls: 0,
    highCalls: 0, // high-accuracy position requests
    highWithoutFine: 0, // ... made while Precise was not granted
    promptOverlaps: 0, // a permission request issued while one was already outstanding
    failPositions: false,
    errorsSeen: [],
  };
  window.__geo = geo;
  const status = () => ({ location: geo.location, coarseLocation: geo.coarse });
  const denial = () =>
    Object.assign(new Error("Location permission request was denied."), {
      code: "OS-PLUG-GLOC-0003",
    });
  const fix = () =>
    new Promise((resolve, reject) =>
      setTimeout(() => {
        if (geo.failPositions) reject(new Error("Could not obtain location in time"));
        else resolve({ timestamp: Date.now(), coords: { ...coords, accuracy: 20 } });
      }, 150)
    );
  const settle = (call) => {
    if (call.kind === "request") call.resolve(status());
    else if (geo.coarse === "granted") fix().then(call.resolve, call.reject);
    else call.reject(denial());
  };
  // Every native call that needs the prompt comes through here.
  const awaitPrompt = (kind) =>
    new Promise((resolve, reject) => {
      const overlapping = geo.waiting.length > 0;
      geo.waiting.push({ kind, resolve, reject });
      if (overlapping) {
        geo.promptOverlaps += 1;
        if (platform === "android") settle(geo.waiting.shift());
      }
    });

  // kind: "granted" (Precise) | "approximate" | "denied" | "prompt-with-rationale" | "dismiss"
  // (nothing changes). settlePlugin false: no native promise ever settles.
  window.__answer = (kind, settlePlugin = true) => {
    if (kind === "approximate") {
      geo.coarse = "granted";
      geo.location = "prompt-with-rationale";
    } else if (kind !== "dismiss") {
      geo.location = kind;
      geo.coarse = kind;
    }
    const calls = geo.waiting.splice(0);
    if (settlePlugin) calls.forEach(settle);
  };

  window.Capacitor = {
    isNativePlatform: () => true,
    getPlatform: () => platform,
    Plugins: {
      Geolocation: {
        async checkPermissions() {
          return status();
        },
        requestPermissions() {
          geo.requestCalls += 1;
          if (geo.location === "granted" || geo.location === "denied") {
            return Promise.resolve(status());
          }
          return awaitPrompt("request");
        },
        getCurrentPosition(options = {}) {
          geo.positionCalls += 1;
          const high = Boolean(options.enableHighAccuracy);
          if (high) geo.highCalls += 1;
          if (high && geo.location !== "granted") geo.highWithoutFine += 1;
          // GeolocationPlugin.getAlias: high accuracy needs `location`, low only coarse.
          const needed = high ? geo.location : geo.coarse;
          if (needed === "granted") return fix();
          if (needed === "denied") return Promise.reject(denial());
          return awaitPrompt("position");
        },
        async watchPosition() {
          return "0";
        },
        async clearWatch() {},
      },
    },
  };

  const pattern = new RegExp(errorCopy, "i");
  setInterval(() => {
    const match = document.body?.innerText?.match(pattern);
    if (match && !geo.errorsSeen.includes(match[0])) geo.errorsSeen.push(match[0]);
  }, 100);
}

const failures = [];

function check(scenario, name, ok, detail) {
  if (!ok) failures.push({ scenario, check: name, detail });
}

// Contexts not yet closed, each with the function that closes it.
const openContexts = new Map();

const closeContext = (context) => openContexts.get(context)();

async function firstLaunch(
  browser,
  platform,
  initialPermission = "prompt",
  initialCoarse = initialPermission
) {
  const context = await browser.newContext();
  // A request can still be in the handler when the context closes, and its pending call then
  // rejects. Only those rejections are ignored. The route stays in place until the context is
  // gone, so a late request cannot reach production.
  let closing = false;
  openContexts.set(context, async () => {
    closing = true;
    openContexts.delete(context);
    await context.close();
  });
  // A native shell points some requests at production; keep QA on the local server.
  await context.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, async (route) => {
    try {
      const url = new URL(route.request().url());
      if (!url.pathname.startsWith("/api/")) return await route.abort();
      const response = await route.fetch({ url: `${BASE}${url.pathname}${url.search}` });
      await route.fulfill({ response });
    } catch (error) {
      if (!closing) throw error;
    }
  });
  const page = await context.newPage();
  await page.addInitScript(stubShell, {
    platform,
    coords: WARWICK,
    initialPermission,
    initialCoarse,
    errorCopy: ERROR_COPY,
  });
  await page.goto(`${BASE}/?fixture=normal`);
  return { context, page };
}

const snapshot = (page) =>
  page.evaluate(() => {
    const session = window.nextTrainNearby?.getNearbySession?.() ?? null;
    const visible = (id) => Boolean(document.getElementById(id)?.getClientRects().length);
    return {
      ...window.__geo,
      waiting: window.__geo.waiting.length,
      station: session?.station ?? null,
      boardEntries: window.nextTrainNearby?.getNearbyBoard?.()?.entries?.length ?? 0,
      pickerVisible: visible("nearby-station-input"),
      dontWaitVisible: visible("nearby-dont-wait-btn"),
      navigatorCalls: window.__navigatorGeoCalls || 0,
      text: document.body.innerText,
    };
  });

/** Poll until predicate(snapshot) or timeout; returns the last snapshot without its page text. */
async function until(page, predicate, timeoutMs) {
  const started = Date.now();
  let state = await snapshot(page);
  while (!predicate(state) && Date.now() - started < timeoutMs) {
    await page.waitForTimeout(150);
    state = await snapshot(page);
  }
  const ok = predicate(state);
  const { text, ...rest } = state;
  return { ok, ms: Date.now() - started, state: rest };
}

const promptOpen = (page) => until(page, (s) => s.waiting > 0, BOOT_MS);
const onWarwick = (s) => Boolean(s.station?.includes("Warwick")) && s.boardEntries > 0;

// otherCallers false is the phone's case: first launch, nothing touched until Allow.
async function longWaitThenAllow(browser, platform, { otherCallers, answer = "granted" }) {
  const name = `${platform}: ${answer === "granted" ? "allow" : answer} after ${UNANSWERED_MS / 1000} s${otherCallers ? ", other callers" : ""}`;
  const { context, page } = await firstLaunch(browser, platform);
  check(name, "prompt opens on first launch", (await promptOpen(page)).ok);
  await page.waitForTimeout(17_000);
  // Every other way into a position request, after the old timer would have fired: a
  // foreground event (which resets the permission cache), the Near me button, a direct caller.
  await page.evaluate((poke) => {
    if (!poke) return;
    window.NextTrainGeo.resetLocationPermissionCache();
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    document.getElementById("nearby-btn")?.click();
    void window.NextTrainGeo.getCurrentPosition({ maximumAge: 300000, timeout: 4000 }).catch(() => {});
  }, otherCallers);
  await page.waitForTimeout(UNANSWERED_MS - 17_000);
  const { state: open } = await until(page, () => true, 0);
  check(name, "no location error while unanswered", open.errorsSeen.length === 0, open.errorsSeen);
  check(name, "no native position request while unanswered", open.positionCalls === 0, open.positionCalls);
  check(name, "one requestPermissions call", open.requestCalls === 1, open.requestCalls);
  check(name, "no overlapping permission requests", open.promptOverlaps === 0, open.promptOverlaps);

  await page.evaluate((kind) => window.__answer(kind), answer);
  const after = await until(page, onWarwick, 8_000);
  check(name, "station and board without another tap", after.ok, after.state);
  check(name, "no location error after Allow", after.state.errorsSeen.length === 0, after.state.errorsSeen);
  check(name, "navigator.geolocation never called", after.state.navigatorCalls === 0);
  if (answer === "approximate") {
    check(name, "no high-accuracy request", after.state.highCalls === 0, after.state.highCalls);
    check(name, "no further permission prompt", after.state.requestCalls === 1, after.state.requestCalls);
  }
  await closeContext(context);
}

async function deny(browser, platform) {
  const name = `${platform}: don't allow`;
  const { context, page } = await firstLaunch(browser, platform);
  check(name, "prompt opens on first launch", (await promptOpen(page)).ok);
  await page.waitForTimeout(3_000);
  await page.evaluate(() => window.__answer("denied"));
  const after = await until(
    page,
    (s) => s.pickerVisible && s.text.includes(HELP_COPY[platform]),
    4_000
  );
  check(name, "help message and station picker within 4 s", after.ok, after.state);
  check(name, "no native position request", after.state.positionCalls === 0, after.state.positionCalls);
  check(name, "permission asked once", after.state.requestCalls === 1, after.state.requestCalls);
  await closeContext(context);
}

async function pickThenAllow(browser) {
  const name = "android: Don't wait, pick, then allow";
  const { context, page } = await firstLaunch(browser, "android");
  check(name, "prompt opens on first launch", (await promptOpen(page)).ok);
  const offer = await until(page, (s) => s.dontWaitVisible, 8_000);
  check(name, "Don't wait offered while the prompt is open", offer.ok, offer.state);
  await page.locator("#nearby-dont-wait-btn").click();
  // The input is read-only in a native shell: the list is the only way to pick.
  await page.locator("#nearby-station-input").click();
  await page.locator("#nearby-station-listbox [role=option]", { hasText: "Edgewater" }).first().click();
  const picked = await until(page, (s) => Boolean(s.station?.includes("Edgewater")), 5_000);
  check(name, "manual pick shows while the prompt is open", picked.ok, picked.state);
  await page.waitForTimeout(20_000);
  await page.evaluate(() => window.__answer("granted"));
  await page.waitForTimeout(4_000);
  const { state } = await until(page, () => true, 0);
  check(name, "later Allow keeps the picked station", Boolean(state.station?.includes("Edgewater")), state);
  check(name, "no location error", state.errorsSeen.length === 0, state.errorsSeen);
  await closeContext(context);
}

async function neverSettles(browser, answer) {
  const name = `android: plugin never settles, ${answer}`;
  const { context, page } = await firstLaunch(browser, "android");
  check(name, "prompt opens on first launch", (await promptOpen(page)).ok);
  await page.waitForTimeout(2_000);
  await page.evaluate((kind) => window.__answer(kind, false), answer);
  const after = await until(
    page,
    answer === "granted" || answer === "approximate"
      ? onWarwick
      : (s) => s.pickerVisible && s.text.includes(HELP_COPY.android),
    8_000
  );
  check(name, "Near me recovers", after.ok, after.state);
  check(name, "no second permission request", after.state.requestCalls === 1, after.state.requestCalls);
  await closeContext(context);
}

async function alreadyGranted(browser) {
  const name = "android: already granted";
  const { context, page } = await firstLaunch(browser, "android", "granted");
  const after = await until(page, onWarwick, BOOT_MS);
  check(name, "station and board promptly", after.ok, after.state);
  check(name, "no requestPermissions call", after.state.requestCalls === 0, after.state.requestCalls);
  const directMs = await page.evaluate(async () => {
    const started = performance.now();
    await window.NextTrainGeo.ensureLocationPermission();
    return performance.now() - started;
  });
  check(name, "no added delay", directMs < 250, directMs);
  await page.evaluate(() =>
    window.NextTrainGeo.getCurrentPosition({ enableHighAccuracy: true, maximumAge: 0 })
  );
  const { state: high } = await until(page, () => true, 0);
  check(name, "Precise keeps high accuracy", high.highCalls > 0, high.highCalls);
  await closeContext(context);
}

async function approximateAlreadyGranted(browser, location) {
  const name = `android: approximate already granted, location ${location}`;
  const { context, page } = await firstLaunch(browser, "android", location, "granted");
  const noPrompt = (step, state) => {
    check(name, `${step}: no requestPermissions call`, state.requestCalls === 0, state.requestCalls);
    check(name, `${step}: no high-accuracy request`, state.highCalls === 0, state.highCalls);
    check(name, `${step}: no location error`, state.errorsSeen.length === 0, state.errorsSeen);
  };
  const opened = await until(page, onWarwick, BOOT_MS);
  check(name, "station from the approximate position", opened.ok, opened.state);
  noPrompt("open", opened.state);

  // Fail every attempt so each caller runs its whole retry ladder.
  const retried = await page.evaluate(async () => {
    window.__geo.failPositions = true;
    const before = window.__geo.positionCalls;
    for (const enableHighAccuracy of [true, false]) {
      await window.NextTrainGeo.getCurrentPosition({
        enableHighAccuracy,
        maximumAge: enableHighAccuracy ? 0 : 1000,
        timeout: 2000,
      }).catch(() => {});
    }
    window.__geo.failPositions = false;
    return window.__geo.positionCalls - before;
  });
  check(name, "retries ran", retried >= 4, retried);
  noPrompt("retries", (await until(page, () => true, 0)).state);

  const beforeTap = (await snapshot(page)).positionCalls;
  await page.locator("#nearby-btn").click({ force: true }); // forceFresh
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))
  );
  await page.waitForTimeout(3_000);
  const { state } = await until(page, () => true, 0);
  check(name, "Near me tap asks for a position", state.positionCalls > beforeTap, state.positionCalls);
  check(name, "board still showing", onWarwick(state), state);
  noPrompt("tap and resume", state);
  await closeContext(context);
}

async function rationaleBeforeAsking(browser) {
  const name = "android: prompt-with-rationale before asking";
  const { context, page } = await firstLaunch(browser, "android", "prompt-with-rationale");
  check(name, "prompt opens", (await promptOpen(page)).ok);
  await page.waitForTimeout(6_000);
  const { state } = await until(page, () => true, 0);
  check(name, "old state is not an answer: no error", state.errorsSeen.length === 0, state.errorsSeen);
  check(name, "no position request", state.positionCalls === 0, state.positionCalls);
  await page.evaluate(() => window.__answer("approximate"));
  const after = await until(page, onWarwick, 8_000);
  check(name, "Approximate loads the board", after.ok, after.state);
  check(name, "no error after answering", after.state.errorsSeen.length === 0, after.state.errorsSeen);
  await closeContext(context);
}

// gone true: the prompt was dismissed, nothing changed and the plugin said nothing. gone false
// cannot happen on a phone (the prompt is modal); it shows that even then no error results.
async function tapWithRequestOutstanding(browser, { gone }) {
  const name = `android: Near me tap, request outstanding, prompt ${gone ? "gone" : "still open"}`;
  const { context, page } = await firstLaunch(browser, "android");
  check(name, "prompt opens on first launch", (await promptOpen(page)).ok);
  if (gone) await page.evaluate(() => window.__answer("dismiss", false));
  await page.waitForTimeout(3_000);
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    document.getElementById("nearby-btn").click();
  });
  await page.waitForTimeout(1_000);
  const { state: untouched } = await until(page, () => true, 0);
  check(name, "no new request without a real tap", untouched.requestCalls === 1, untouched.requestCalls);
  await page.locator("#nearby-btn").click({ force: true });
  const asked = await until(page, (s) => s.requestCalls === 2 && s.waiting === 1, 4_000);
  check(name, "the tap asks again", asked.ok, asked.state);
  await page.waitForTimeout(3_000);
  const { state: open } = await until(page, () => true, 0);
  check(name, "no error while the new prompt is open", open.errorsSeen.length === 0, open.errorsSeen);
  if (gone) {
    check(name, "no overlapping permission requests", open.promptOverlaps === 0, open.promptOverlaps);
  }
  await page.evaluate(() => window.__answer("granted"));
  const after = await until(page, onWarwick, 8_000);
  check(name, "station and board after Allow", after.ok, after.state);
  check(name, "no location error", after.state.errorsSeen.length === 0, after.state.errorsSeen);
  await closeContext(context);
}

async function run() {
  let server;
  const browser = await chromium.launch({ headless: true });
  try {
    server = await ensureDevServer();
    const scenarios = [
      longWaitThenAllow(browser, "android", { otherCallers: false }),
      longWaitThenAllow(browser, "android", { otherCallers: true }),
      longWaitThenAllow(browser, "ios", { otherCallers: false }),
      longWaitThenAllow(browser, "ios", { otherCallers: true }),
      deny(browser, "android"),
      deny(browser, "ios"),
      pickThenAllow(browser),
      neverSettles(browser, "granted"),
      neverSettles(browser, "denied"),
      neverSettles(browser, "prompt-with-rationale"),
      alreadyGranted(browser),
      approximateAlreadyGranted(browser, "prompt"),
      approximateAlreadyGranted(browser, "prompt-with-rationale"),
      approximateAlreadyGranted(browser, "denied"),
      longWaitThenAllow(browser, "android", { otherCallers: false, answer: "approximate" }),
      neverSettles(browser, "approximate"),
      rationaleBeforeAsking(browser),
      tapWithRequestOutstanding(browser, { gone: true }),
      tapWithRequestOutstanding(browser, { gone: false }),
    ];
    for (const result of await Promise.allSettled(scenarios)) {
      if (result.status === "rejected") {
        failures.push({ check: "scenario threw", detail: String(result.reason?.message || result.reason) });
      }
    }

    if (failures.length) {
      console.error("FAIL geo-first-launch-permission-prompt:", JSON.stringify(failures, null, 1));
      process.exitCode = 1;
    } else {
      console.log("PASS geo-first-launch-permission-prompt");
    }
  } finally {
    // A scenario that threw part-way never closed its context.
    await Promise.allSettled([...openContexts.keys()].map(closeContext));
    await browser.close();
    await stopDevServer(server);
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
