/**
 * The one `putImpl` every snapshot writer uses, selected by GTFS_STORE:
 *   blob (default) - Vercel Blob only
 *   r2             - Cloudflare R2 only
 *   both           - R2 first, then Blob; either failing fails the whole write
 *
 * One exception to "R2 first": in `both`, the refresh status record still goes to Blob
 * when R2 fails (the write then throws), so a failed run can be seen by qa/prod-sweep.mjs.
 * That Blob copy is marked failed (`ok: false`, `storeError`), whatever the record said.
 *
 * `blobPut` is passed in by the caller: this file is under lib/ and cannot import
 * "@vercel/blob" (see qa/lib-bare-import-gate.mjs).
 *
 * @see docs/go-live-ops.md "Snapshot storage (R2)"
 */
import { REFRESH_STATUS_BLOB_PATH } from "./blob-fixtures.js";
import { createR2Put, missingR2Env } from "./r2-put.js";

const STORES = ["blob", "r2", "both"];

/**
 * R2 limits for the daily cron, which runs inside api/health.js's 300s maxDuration.
 * Worst case in R2: 60s budget plus 6 status writes (4 cities + final + one rewrite of
 * a failed final) at 5s = 90s, leaving over 200s for downloads, trims and Blob writes. 15s per request is enough for
 * the largest cron snapshot (brisbane, about 3MB) at 0.2MB/s.
 */
export const CRON_R2_LIMITS = { timeoutMs: 15_000, budgetMs: 60_000, statusFloorMs: 5_000 };

export function gtfsStore(env = process.env) {
  const store = env.GTFS_STORE || "blob";
  if (!STORES.includes(store)) {
    throw new Error(`GTFS_STORE must be one of ${STORES.join(", ")} (got "${store}")`);
  }
  return store;
}

/** Names of the env vars the selected store needs that are unset. */
export function missingStoreEnv(env = process.env) {
  const store = gtfsStore(env);
  return [
    ...(store !== "r2" && !env.BLOB_READ_WRITE_TOKEN ? ["BLOB_READ_WRITE_TOKEN"] : []),
    ...(store !== "blob" ? missingR2Env(env) : []),
  ];
}

/** The status record, no longer claiming success. An earlier `storeError` is kept. */
function asFailedStatus(body, message) {
  const report = JSON.parse(body);
  return JSON.stringify({ ...report, ok: false, storeError: report.storeError ?? message }, null, 2);
}

/**
 * The environment is read on every write, not at creation, so callers may build
 * this before loadEnvLocal() runs.
 *
 * In `r2` and `both`, the returned function's `storeError` holds the first failed write
 * to either store, if any, so a run whose failed writes are best-effort (the status
 * record) can still report it. It is never set in `blob` mode.
 *
 * @param {{ blobPut: Function, r2Put?: Function, r2Limits?: object, env?: Record<string,string|undefined> }} deps
 * @returns {((pathname: string, body: string|Buffer, opts: object) => Promise<{url:string}>) & { storeError?: string }}
 */
export function createGtfsPut({ blobPut, env = process.env, r2Limits, r2Put = createR2Put({ env, ...r2Limits }) }) {
  async function gtfsPut(pathname, body, opts) {
    const store = gtfsStore(env);
    if (store === "blob") {
      return blobPut(pathname, body, opts);
    }
    if (store === "r2" && !env.NEXT_TRAIN_GTFS_BLOB_BASE) {
      // Otherwise writes go to R2 while every read still comes from the now-frozen Blob store.
      throw new Error("GTFS_STORE=r2 needs NEXT_TRAIN_GTFS_BLOB_BASE set to the R2 public base");
    }
    const named = async (name, put, content = body) => {
      try {
        return await put(pathname, content, opts);
      } catch (error) {
        const message = `GTFS_STORE=${store}: write to ${name} store failed for ${pathname}: ${error?.message ?? error}`;
        gtfsPut.storeError ??= message;
        throw new Error(message);
      }
    };
    let r2Result;
    try {
      r2Result = await named("r2", r2Put);
    } catch (error) {
      if (store === "both" && pathname === REFRESH_STATUS_BLOB_PATH) {
        await named("blob", blobPut, asFailedStatus(body, error.message));
      }
      throw error;
    }
    return store === "r2" ? r2Result : named("blob", blobPut);
  }
  return gtfsPut;
}
