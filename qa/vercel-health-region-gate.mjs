/**
 * Offline, no-network gate for the project's Vercel function region
 * (docs/jim-brief-vercel-project-region-syd1.md, 26 Dec 2026).
 *
 * Every function runs in syd1: the Hobby plan allows a single region only,
 * and the Canberra GTFS refresh host (www.transport.act.gov.au, behind
 * Cloudflare) serves a 403 challenge to US servers but returns 200 from syd1
 * (docs/jim-brief-canberra-refresh-region.md).
 *
 * Three static assertions, all read from source text / JSON on disk:
 *  1. vercel.json's top-level "regions" is exactly ["syd1"].
 *  2. No "functions" block sets a different region ("regions" or
 *     "preferredRegion"), which would make the project multi-region again.
 *  3. lib/gtfs-refresh.js's STANDALONE "canberra" entry's url host is
 *     www.transport.act.gov.au - if that ever changes (e.g. an ACT
 *     open-data mirror is found), Canberra is no longer a reason to stay in
 *     syd1; this check's failure is the signal to re-read that comment.
 *
 * Usage: node qa/vercel-health-region-gate.mjs
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import assert from "assert";
import { STANDALONE } from "../lib/gtfs-refresh.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function fail(message) {
  console.error(`vercel-health-region-gate: FAIL - ${message}`);
  process.exitCode = 1;
}

const vercelJsonPath = path.join(repoRoot, "vercel.json");
const vercelJson = JSON.parse(fs.readFileSync(vercelJsonPath, "utf8"));

// --- Check 1: the project-wide region is exactly ["syd1"] -----------------
try {
  assert.deepStrictEqual(
    vercelJson.regions,
    ["syd1"],
    `vercel.json's top-level "regions" must be exactly ["syd1"], got ${JSON.stringify(vercelJson.regions)}`
  );
} catch (error) {
  fail(error.message);
}

// --- Check 2: no function is pinned anywhere else -------------------------
for (const [name, config] of Object.entries(vercelJson.functions ?? {})) {
  for (const key of ["regions", "preferredRegion"]) {
    if (config[key] === undefined) continue;
    const regions = [config[key]].flat();
    if (regions.length !== 1 || regions[0] !== "syd1") {
      fail(
        `functions["${name}"].${key} is ${JSON.stringify(config[key])} - Hobby allows a single region, ` +
          "so no function may run outside syd1"
      );
    }
  }
}

// --- Check 3: canberra's upstream host is still what the pin is for ------
const canberraEntry = STANDALONE.find((e) => e.city === "canberra");
if (!canberraEntry) {
  fail('lib/gtfs-refresh.js STANDALONE has no "canberra" entry - has canberra been retired or renamed?');
} else {
  let host;
  try {
    host = new URL(canberraEntry.url).host;
  } catch (error) {
    fail(`canberra STANDALONE entry's url is not a valid URL: ${canberraEntry.url}`);
  }
  if (host && host !== "www.transport.act.gov.au") {
    fail(
      `canberra STANDALONE entry's url host is "${host}", not "www.transport.act.gov.au" - if the source ` +
        "has moved (e.g. an ACT open-data mirror), re-check whether Canberra still " +
        "needs syd1 before moving the project region (see the comment above the STANDALONE entry and " +
        "docs/jim-brief-canberra-refresh-region.md)"
    );
  }
}

if (process.exitCode) {
  console.error("vercel-health-region-gate: FAIL");
} else {
  console.log(
    "vercel-health-region-gate: ok - project region is syd1 only, no function pinned elsewhere, " +
      "canberra upstream host unchanged"
  );
}
