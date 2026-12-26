/**
 * Cloudflare R2 `putImpl`: the same `(pathname, body, opts) => { url }` shape as
 * `put` from "@vercel/blob", implemented as a SigV4-signed S3 `PUT` with only
 * node:crypto and global fetch (no npm dependency - see qa/lib-bare-import-gate.mjs).
 *
 * Errors never contain credentials, the account ID or the bucket: the endpoint URL,
 * the response body and fetch's `cause` are all left out on purpose.
 *
 * @see docs/jim-brief-gtfs-blob-to-r2.md
 */
import { createHash, createHmac } from "node:crypto";
import { GTFS_FIXTURE_BLOB_BASE, REFRESH_STATUS_BLOB_PATH } from "./blob-fixtures.js";

export const R2_REQUIRED_ENV = ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"];

/**
 * Cache-Control for snapshots and manifests. 60s, the same as the status record:
 * an overwrite must be visible to the refresh script's read-back (it retries for
 * 60s) and to the next manifest read. It costs next to nothing, because readers
 * already cache for 6h per instance and revalidate with If-Modified-Since / ETag,
 * and R2 has no egress charge. (Only matters behind a custom domain; r2.dev does not cache.)
 */
export const R2_DEFAULT_MAX_AGE = 60;

const ATTEMPTS = 3;
/** Default per-request timeout, for the scripts: the largest snapshot (goteborg, 67MB) needs about 1.1MB/s. */
export const R2_TIMEOUT_MS = 60_000;

/**
 * Rejects after `ms` even if `run` ignores its abort signal or never settles.
 * The timer is cleared either way, so it never holds the process open.
 */
async function withDeadline(ms, run) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error("timed out"), { name: "TimeoutError" }));
      controller.abort();
    }, ms);
  });
  try {
    return await Promise.race([run(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

const sha256Hex = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();
const encodeRfc3986 = (s) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * AWS Signature Version 4 `Authorization` header (no query string support - not needed here).
 * `headers` must hold every header to be signed, including `host`, `x-amz-date`
 * and `x-amz-content-sha256`; `path` is already URI-encoded.
 */
export function signV4({ method, path, headers, payloadHash, accessKeyId, secretAccessKey, region, service }) {
  const entries = Object.entries(headers)
    .map(([name, value]) => [name.toLowerCase(), String(value).trim().replace(/\s+/g, " ")])
    .sort(([a], [b]) => (a < b ? -1 : 1));
  const signedHeaders = entries.map(([name]) => name).join(";");
  const amzDate = entries.find(([name]) => name === "x-amz-date")[1];
  const date = amzDate.slice(0, 8);
  const canonicalRequest = [
    method,
    path,
    "",
    entries.map(([name, value]) => `${name}:${value}\n`).join(""),
    signedHeaders,
    payloadHash,
  ].join("\n");
  const scope = `${date}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join("\n");
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, date), region), service), "aws4_request");
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

/** Public read URL of an object key ("gtfs/x.zip"). The base may be given with or without its /gtfs suffix. */
export function r2PublicUrl(pathname, env = process.env) {
  const base = String(env.R2_PUBLIC_BASE || GTFS_FIXTURE_BLOB_BASE).replace(/\/+$/, "").replace(/\/gtfs$/, "");
  return `${base}/${pathname}`;
}

export function missingR2Env(env = process.env) {
  return R2_REQUIRED_ENV.filter((name) => !env[name]);
}

/**
 * `timeoutMs` bounds each request. `budgetMs` bounds the time this instance spends in R2
 * altogether (requests and retry waits), for callers with a hard deadline of their own.
 * Once it is used up, uploads fail at once, except the refresh status record, which
 * still gets one attempt of up to `statusFloorMs` per write.
 *
 * @param {{ env?: Record<string,string|undefined>, fetchImpl?: typeof fetch, now?: () => Date,
 *   sleep?: (ms: number) => Promise<void>, timeoutMs?: number, budgetMs?: number,
 *   statusFloorMs?: number, clock?: () => number }} [deps]
 */
export function createR2Put({
  env = process.env,
  fetchImpl,
  now = () => new Date(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeoutMs = R2_TIMEOUT_MS,
  budgetMs = Infinity,
  statusFloorMs = 0,
  clock = Date.now,
} = {}) {
  let spentMs = 0;
  return async function r2Put(pathname, body, opts = {}) {
    const missing = missingR2Env(env);
    if (missing.length) {
      throw new Error(`R2 upload of ${pathname}: missing env var(s) ${missing.join(", ")}`);
    }
    const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
    const host = `${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
    const path = `/${[env.R2_BUCKET, ...pathname.split("/")].map(encodeRfc3986).join("/")}`;
    const payloadHash = sha256Hex(payload);
    const floorMs = pathname === REFRESH_STATUS_BLOB_PATH ? Math.min(statusFloorMs, timeoutMs) : 0;

    let failure = "";
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      const headers = {
        "cache-control": `public, max-age=${opts.cacheControlMaxAge ?? R2_DEFAULT_MAX_AGE}`,
        "content-type": opts.contentType || "application/octet-stream",
        "x-amz-content-sha256": payloadHash,
        "x-amz-date": now().toISOString().replace(/[-:]|\.\d{3}/g, ""),
      };
      const authorization = signV4({
        method: "PUT",
        path,
        headers: { ...headers, host },
        payloadHash,
        accessKeyId: env.R2_ACCESS_KEY_ID,
        secretAccessKey: env.R2_SECRET_ACCESS_KEY,
        region: "auto",
        service: "s3",
      });
      const limitMs = Math.max(Math.min(timeoutMs, budgetMs - spentMs), floorMs);
      if (limitMs <= 0) {
        failure ||= `time budget of ${budgetMs}ms for this run is used up`;
        break;
      }
      let retryable = true;
      const startedAt = clock();
      let timedOutMs = 0;
      try {
        // `host` is signed but not passed: fetch sets it from the URL.
        const { response, errorBody } = await withDeadline(limitMs, async (signal) => {
          const response = await (fetchImpl ?? fetch)(`https://${host}${path}`, {
            method: "PUT",
            headers: { ...headers, authorization },
            body: payload,
            signal,
          });
          return { response, errorBody: response.ok ? "" : await response.text().catch(() => "") };
        });
        if (response.ok) {
          return { url: r2PublicUrl(pathname, env) };
        }
        // Only the S3 error code: some error bodies echo the access key ID.
        const code = /<Code>([A-Za-z0-9]+)<\/Code>/.exec(errorBody)?.[1];
        failure = `HTTP ${response.status}${code ? ` ${code}` : ""}`;
        retryable = response.status >= 500 || response.status === 429;
      } catch (error) {
        const code = error?.cause?.code ?? error?.name;
        const safeCode = /^[A-Za-z0-9_]+$/.test(code ?? "") ? code : "network error";
        if (safeCode === "TimeoutError") timedOutMs = limitMs;
        failure = `request failed (${safeCode}${timedOutMs ? ` after ${timedOutMs}ms` : ""})`;
      } finally {
        // A timer can fire a millisecond early; a timeout always costs its whole limit.
        spentMs += Math.max(clock() - startedAt, timedOutMs);
      }
      const backoffMs = 1000 * attempt;
      if (!retryable || attempt === ATTEMPTS || budgetMs - spentMs <= backoffMs) break;
      await sleep(backoffMs);
      spentMs += backoffMs;
    }
    throw new Error(`R2 upload of ${pathname} failed: ${failure}`);
  };
}
