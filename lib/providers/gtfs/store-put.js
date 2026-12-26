/**
 * The one `putImpl` every snapshot writer uses, selected by GTFS_STORE:
 *   blob (default) - Vercel Blob only
 *   r2             - Cloudflare R2 only
 *   both           - R2 first, then Blob; either failing fails the whole write
 *
 * `blobPut` is passed in by the caller: this file is under lib/ and cannot import
 * "@vercel/blob" (see qa/lib-bare-import-gate.mjs).
 *
 * @see docs/go-live-ops.md "Snapshot storage (R2)"
 */
import { createR2Put, missingR2Env } from "./r2-put.js";

const STORES = ["blob", "r2", "both"];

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

/**
 * The environment is read on every write, not at creation, so callers may build
 * this before loadEnvLocal() runs.
 *
 * @param {{ blobPut: Function, r2Put?: Function, env?: Record<string,string|undefined> }} deps
 * @returns {(pathname: string, body: string|Buffer, opts: object) => Promise<{url:string}>}
 */
export function createGtfsPut({ blobPut, env = process.env, r2Put = createR2Put({ env }) }) {
  return async function gtfsPut(pathname, body, opts) {
    const store = gtfsStore(env);
    if (store === "blob") {
      return blobPut(pathname, body, opts);
    }
    if (store === "r2" && !env.NEXT_TRAIN_GTFS_BLOB_BASE) {
      // Otherwise writes go to R2 while every read still comes from the now-frozen Blob store.
      throw new Error("GTFS_STORE=r2 needs NEXT_TRAIN_GTFS_BLOB_BASE set to the R2 public base");
    }
    const named = async (name, put) => {
      try {
        return await put(pathname, body, opts);
      } catch (error) {
        throw new Error(`GTFS_STORE=${store}: write to ${name} store failed for ${pathname}: ${error?.message ?? error}`);
      }
    };
    const r2Result = await named("r2", r2Put);
    return store === "r2" ? r2Result : named("blob", blobPut);
  };
}
