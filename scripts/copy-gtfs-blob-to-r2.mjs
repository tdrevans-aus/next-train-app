#!/usr/bin/env node
/**
 * One-off copy of every GTFS snapshot object from the Vercel Blob public base to
 * Cloudflare R2, verified by re-downloading each from the R2 public base and
 * comparing SHA-256 (docs/jim-brief-gtfs-blob-to-r2.md). Run by
 * .github/workflows/copy-gtfs-blob-to-r2.yml; safe to re-run (R2 overwrites).
 *
 * Usage: node scripts/copy-gtfs-blob-to-r2.mjs [--dry-run]
 *   --dry-run  HEAD the source objects only; needs no credentials.
 * Env: R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_PUBLIC_BASE.
 *
 * The source is always the code's Blob base, never NEXT_TRAIN_GTFS_BLOB_BASE:
 * after cutover that points at R2.
 * Behind a proxy, run with NODE_USE_ENV_PROXY=1.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadEnvLocal } from "../lib/load-env-local.js";
import { GTFS_DEFAULT_BLOB_BASE, REFRESH_STATUS_BLOB_PATH } from "../lib/providers/gtfs/blob-fixtures.js";
import { createR2Put, missingR2Env, r2PublicUrl } from "../lib/providers/gtfs/r2-put.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CALL_RE = /gtfsFixtureBlobUrl\(\s*["'`]([a-z0-9-]+)["'`]\s*\)/g;

/** Every literal gtfsFixtureBlobUrl("<key>") under lib/ and scripts/, so the list cannot drift. */
export function listSnapshotCities(root = ROOT) {
  const cities = new Set();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (/\.m?js$/.test(entry.name)) {
        for (const match of readFileSync(path, "utf8").matchAll(CALL_RE)) cities.add(match[1]);
      }
    }
  };
  walk(join(root, "lib"));
  walk(join(root, "scripts"));
  return [...cities].sort();
}

export function listObjects(cities = listSnapshotCities()) {
  return [
    ...cities.flatMap((city) => [
      { key: `gtfs/${city}.zip`, contentType: "application/zip" },
      { key: `gtfs/${city}.json`, contentType: "application/json" },
    ]),
    { key: REFRESH_STATUS_BLOB_PATH, contentType: "application/json", cacheControlMaxAge: 60 },
  ];
}

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");

/**
 * @returns {Promise<{ lines: string[], counts: Record<string, number>, ok: boolean }>}
 *   ok is false on any hash mismatch or failed object, on any snapshot zip missing at the
 *   source (listed in missingZips), or if there was no zip to copy. A manifest or status
 *   record that is 404 at the source is only reported as missing.
 */
export async function copySnapshots({
  objects = listObjects(),
  dryRun = false,
  env = process.env,
  fetchImpl = fetch,
  putImpl = createR2Put({ env }),
  log = console.log,
} = {}) {
  const lines = [];
  const counts = { found: 0, copied: 0, missing: 0, mismatch: 0, failed: 0 };
  let zips = 0;
  const missingZips = [];
  const report = (status, key, detail = "") => {
    counts[status] += 1;
    const line = `${status.padEnd(8)} ${key}${detail ? `  ${detail}` : ""}`;
    lines.push(line);
    log(line);
  };
  // Cache-busted so a CDN copy of an overwritten object is never what gets copied or verified.
  const bust = () => `?t=${Date.now()}`;

  for (const { key, contentType, cacheControlMaxAge } of objects) {
    const sourceUrl = `${GTFS_DEFAULT_BLOB_BASE}/${key.replace(/^gtfs\//, "")}`;
    try {
      const source = await fetchImpl(`${sourceUrl}${bust()}`, dryRun ? { method: "HEAD" } : {});
      if (source.status === 404) {
        if (key.endsWith(".zip")) missingZips.push(key);
        report("missing", key, "(not at source)");
        continue;
      }
      if (!source.ok) {
        report("failed", key, `source HTTP ${source.status}`);
        continue;
      }
      if (key.endsWith(".zip")) zips += 1;
      if (dryRun) {
        const length = source.headers.get("content-length");
        report("found", key, length ? `${length} bytes` : "");
        continue;
      }
      const body = Buffer.from(await source.arrayBuffer());
      await putImpl(key, body, { contentType, cacheControlMaxAge });
      const copy = await fetchImpl(`${r2PublicUrl(key, env)}${bust()}`);
      if (!copy.ok) {
        report("failed", key, `R2 public read HTTP ${copy.status}`);
        continue;
      }
      const copyHash = sha256(Buffer.from(await copy.arrayBuffer()));
      if (copyHash !== sha256(body)) {
        report("mismatch", key, "SHA-256 differs between Blob and R2");
        continue;
      }
      report("copied", key, `${body.length} bytes sha256=${copyHash.slice(0, 12)}`);
    } catch (error) {
      report("failed", key, error?.message ?? String(error));
    }
  }
  const ok = counts.mismatch === 0 && counts.failed === 0 && missingZips.length === 0 && zips > 0;
  return { lines, counts, missingZips, ok };
}

async function main() {
  loadEnvLocal();
  const dryRun = process.argv.includes("--dry-run");
  if (!dryRun) {
    const missing = [...missingR2Env(), ...(process.env.R2_PUBLIC_BASE ? [] : ["R2_PUBLIC_BASE"])];
    if (missing.length) {
      console.error(`::error::Missing required secret(s): ${missing.join(", ")}. Add them as GitHub Actions secrets on this repo.`);
      process.exit(1);
    }
  }
  const cities = listSnapshotCities();
  console.log(`${dryRun ? "DRY RUN: " : ""}${cities.length} snapshot keys in code: ${cities.join(", ")}`);
  const { counts, missingZips, ok } = await copySnapshots({ objects: listObjects(cities), dryRun });
  if (missingZips.length) {
    console.error(`::error::Snapshot zip(s) missing at source: ${missingZips.join(", ")}`);
  }
  console.log(`\n${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(" ")} -> ${ok ? "OK" : "FAILED"}`);
  process.exit(ok ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
