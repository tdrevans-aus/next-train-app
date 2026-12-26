/**
 * Offline, no credentials, no network — the R2 snapshot writer, the GTFS_STORE selector
 * and the Blob-to-R2 copy (docs/jim-brief-gtfs-blob-to-r2.md).
 *
 * Expected signatures are not this code's output:
 *  - the first is AWS's published "PUT Object" SigV4 example (S3 API reference,
 *    "Signature Calculations: Transferring Payload in a Single Chunk");
 *  - the second was derived with a standalone Python hashlib/hmac script for the fixed
 *    R2 request below.
 *
 * Usage: node qa/gtfs-r2-put-gate.mjs
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { inspect } from "node:util";
import { createR2Put, signV4 } from "../lib/providers/gtfs/r2-put.js";
import { CRON_R2_LIMITS, createGtfsPut, gtfsStore, missingStoreEnv } from "../lib/providers/gtfs/store-put.js";
import { GTFS_DEFAULT_BLOB_BASE, REFRESH_STATUS_BLOB_PATH } from "../lib/providers/gtfs/blob-fixtures.js";
import { runGtfsRefresh, STANDALONE, SHARED_GROUPS } from "../lib/gtfs-refresh.js";
import { copySnapshots, listObjects, listSnapshotCities } from "../scripts/copy-gtfs-blob-to-r2.mjs";

const sha = (s) => createHash("sha256").update(s).digest("hex");

// 1. AWS published test vector.
{
  const payloadHash = sha("Welcome to Amazon S3.");
  const authorization = signV4({
    method: "PUT",
    path: "/test%24file.text",
    headers: {
      Date: "Fri, 24 May 2013 00:00:00 GMT",
      Host: "examplebucket.s3.amazonaws.com",
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": "20130524T000000Z",
      "x-amz-storage-class": "REDUCED_REDUNDANCY",
    },
    payloadHash,
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    region: "us-east-1",
    service: "s3",
  });
  assert.equal(
    authorization,
    "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
      "SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class, " +
      "Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd"
  );
}

const env = {
  R2_ACCOUNT_ID: "testaccount",
  R2_ACCESS_KEY_ID: "testkeyid0000",
  R2_SECRET_ACCESS_KEY: "testsecretkey0000",
  R2_BUCKET: "test-bucket",
  R2_PUBLIC_BASE: "https://pub-test.r2.dev/gtfs",
};
const now = () => new Date("2026-12-26T03:17:00.000Z");
const secrets = [env.R2_ACCOUNT_ID, env.R2_ACCESS_KEY_ID, env.R2_SECRET_ACCESS_KEY, env.R2_BUCKET];

// 2. The request r2Put sends, and the option-to-header mapping.
{
  const calls = [];
  const fetchImpl = async (url, init) => (calls.push({ url, init }), new Response(null, { status: 200 }));
  const put = createR2Put({ env, fetchImpl, now });
  const result = await put("gtfs/perth.zip", Buffer.from("hello r2"), {
    access: "public",
    allowOverwrite: true,
    contentType: "application/zip",
  });
  assert.equal(result.url, "https://pub-test.r2.dev/gtfs/perth.zip");
  const [{ url, init }] = calls;
  assert.equal(url, "https://testaccount.r2.cloudflarestorage.com/test-bucket/gtfs/perth.zip");
  assert.equal(init.method, "PUT");
  assert.equal(init.headers["content-type"], "application/zip");
  assert.equal(init.headers["cache-control"], "public, max-age=60", "snapshot default max-age");
  assert.equal(init.headers["x-amz-date"], "20261226T031700Z");
  assert.equal(init.headers["x-amz-content-sha256"], sha("hello r2"));
  assert.equal(
    init.headers.authorization,
    "AWS4-HMAC-SHA256 Credential=testkeyid0000/20261226/auto/s3/aws4_request, " +
      "SignedHeaders=cache-control;content-type;host;x-amz-content-sha256;x-amz-date, " +
      "Signature=53c9b6a9bcd7352b205892385fec74588e0bbba5e5356e79c4314752c67e4b5e"
  );
  await put("gtfs/_refresh-status.json", "{}", { contentType: "application/json", cacheControlMaxAge: 300 });
  assert.equal(calls[1].init.headers["cache-control"], "public, max-age=300", "cacheControlMaxAge maps to Cache-Control");
  assert.equal(calls[1].init.headers["content-type"], "application/json");
  // A base given without /gtfs gives the same object URL.
  const bare = createR2Put({ env: { ...env, R2_PUBLIC_BASE: "https://pub-test.r2.dev/" }, fetchImpl, now });
  assert.equal((await bare("gtfs/a.json", "{}")).url, "https://pub-test.r2.dev/gtfs/a.json");
}

// 3. Failures retry only when worth it, and never leak credentials into errors or logs.
{
  const logged = [];
  const originals = ["log", "warn", "error", "info", "debug"].map((m) => [m, console[m]]);
  for (const [m] of originals) console[m] = (...args) => logged.push(inspect(args));
  const errors = [];
  let attempts = 0;
  try {
    const leaky = `<Error><Code>InvalidAccessKeyId</Code><AWSAccessKeyId>${env.R2_ACCESS_KEY_ID}</AWSAccessKeyId></Error>`;
    const cases = [
      { expected: 1, fetchImpl: async () => new Response(leaky, { status: 403 }) },
      { expected: 3, fetchImpl: async () => new Response(`<Code>${secrets.join(" ")}</Code>`, { status: 503 }) },
      {
        expected: 3,
        fetchImpl: async (url, init) => {
          throw new TypeError(`fetch failed ${url} ${init.headers.authorization}`, {
            cause: Object.assign(new Error(`ENOTFOUND ${url}`), { code: "ENOTFOUND" }),
          });
        },
      },
    ];
    for (const { expected, fetchImpl } of cases) {
      attempts = 0;
      const put = createR2Put({
        env,
        now,
        sleep: async () => {},
        fetchImpl: (...args) => ((attempts += 1), fetchImpl(...args)),
      });
      await put("gtfs/perth.zip", "x", {}).then(
        () => assert.fail("expected the upload to reject"),
        (error) => errors.push(error)
      );
      assert.equal(attempts, expected);
    }
    await createR2Put({ env: { ...env, R2_BUCKET: "" } })("gtfs/perth.zip", "x").catch((e) => errors.push(e));
  } finally {
    for (const [m, fn] of originals) console[m] = fn;
  }
  assert.equal(errors.length, 4);
  assert.match(errors[0].message, /HTTP 403 InvalidAccessKeyId/);
  assert.match(errors[2].message, /ENOTFOUND/);
  assert.match(errors[3].message, /missing env var\(s\) R2_BUCKET/);
  const everything = [...errors.map((e) => inspect(e, { depth: 5 })), ...logged].join("\n");
  for (const secret of secrets) {
    assert.ok(!everything.includes(secret), "a credential appeared in an error or log");
  }
  assert.ok(!everything.includes("AWS4-HMAC-SHA256"), "the Authorization header appeared in an error or log");
}

// 4. The GTFS_STORE selector.
{
  const fakes = ({ failR2 = false, failBlob = false } = {}) => {
    const calls = [];
    const make = (name, fail) => async (pathname, body, opts) => {
      calls.push([name, pathname, body, opts]);
      if (fail) throw new Error(`${name} boom`);
      return { url: `${name}:${pathname}` };
    };
    return { calls, blobPut: make("blob", failBlob), r2Put: make("r2", failR2) };
  };
  const run = async (storeEnv, options) => {
    const f = fakes(options);
    const put = createGtfsPut({ blobPut: f.blobPut, r2Put: f.r2Put, env: storeEnv });
    const opts = { access: "public" };
    let result;
    let error;
    try {
      result = await put("gtfs/a.zip", "body", opts);
    } catch (e) {
      error = e;
    }
    for (const call of f.calls) assert.deepEqual(call.slice(1), ["gtfs/a.zip", "body", opts], "arguments pass through");
    return { order: f.calls.map((c) => c[0]), result, error };
  };
  const readR2 = { NEXT_TRAIN_GTFS_BLOB_BASE: "https://pub-test.r2.dev/gtfs" };

  for (const storeEnv of [{}, { GTFS_STORE: "" }, { GTFS_STORE: "blob" }]) {
    const r = await run(storeEnv);
    assert.deepEqual(r.order, ["blob"], "default is Blob only");
    assert.equal(r.result.url, "blob:gtfs/a.zip");
  }
  assert.deepEqual((await run({ GTFS_STORE: "r2", ...readR2 })).order, ["r2"]);
  assert.deepEqual((await run({ GTFS_STORE: "both" })).order, ["r2", "blob"], "R2 first, then Blob");

  const r2Down = await run({ GTFS_STORE: "both" }, { failR2: true });
  assert.deepEqual(r2Down.order, ["r2"], "Blob is not written after an R2 failure");
  assert.match(r2Down.error.message, /write to r2 store failed for gtfs\/a\.zip: r2 boom/);
  const blobDown = await run({ GTFS_STORE: "both" }, { failBlob: true });
  assert.deepEqual(blobDown.order, ["r2", "blob"]);
  assert.match(blobDown.error.message, /write to blob store failed/);

  const stranded = await run({ GTFS_STORE: "r2" });
  assert.deepEqual(stranded.order, []);
  assert.match(stranded.error.message, /NEXT_TRAIN_GTFS_BLOB_BASE/);
  const typo = await run({ GTFS_STORE: "R2" });
  assert.deepEqual(typo.order, []);
  assert.match(typo.error.message, /GTFS_STORE must be one of/);

  assert.equal(gtfsStore({}), "blob");
  assert.deepEqual(missingStoreEnv({}), ["BLOB_READ_WRITE_TOKEN"]);
  assert.deepEqual(missingStoreEnv({ GTFS_STORE: "r2", ...env }), []);
  assert.deepEqual(missingStoreEnv({ GTFS_STORE: "both", ...env }), ["BLOB_READ_WRITE_TOKEN"]);
}

/**
 * runGtfsRefresh over one synthetic city, offline. By default its upstream is unchanged,
 * so it succeeds and only the status record is written; `changed` publishes it.
 */
async function refreshOneCity(putImpl, { changed = false } = {}) {
  const saved = [STANDALONE.splice(0), SHARED_GROUPS.splice(0)];
  const originals = { fetch: globalThis.fetch, log: console.log, error: console.error };
  globalThis.fetch = async (url) =>
    String(url).endsWith(".json")
      ? Response.json({ etag: changed ? "old" : "v1" })
      : new Response(null, { headers: { etag: "v1" } });
  console.log = console.error = () => {};
  STANDALONE.push({
    city: "canberra",
    url: "http://qa.invalid/gtfs.zip",
    build: () => ({ output: { "calendar.txt": "service_id,start_date,end_date\n" } }),
  });
  try {
    return await runGtfsRefresh({ putImpl });
  } finally {
    STANDALONE.splice(0, STANDALONE.length, ...saved[0]);
    SHARED_GROUPS.push(...saved[1]);
    Object.assign(globalThis, { fetch: originals.fetch });
    Object.assign(console, { log: originals.log, error: originals.error });
  }
}

// 5. A stuck R2 (a fetch that never settles and ignores its abort signal).
{
  const stuck = () => {
    const calls = [];
    return { calls, fetchImpl: (url, init) => (calls.push({ url, signal: init.signal }), new Promise(() => {})) };
  };
  // Fails, instead of hanging the suite, if a timeout is ever removed.
  const within = async (ms, promise) => {
    let timer;
    const guard = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new assert.AssertionError({ message: `still pending after ${ms}ms` })), ms);
    });
    try {
      return await Promise.race([promise, guard]);
    } finally {
      clearTimeout(timer);
    }
  };
  const rejection = (promise) =>
    within(2000, promise).then(
      () => assert.fail("expected the upload to reject"),
      (error) => (assert.notEqual(error.code, "ERR_ASSERTION", error.message), error)
    );
  const noSleep = async () => {};

  const one = stuck();
  const put = createR2Put({ env, fetchImpl: one.fetchImpl, sleep: noSleep, timeoutMs: 20 });
  const error = await rejection(put("gtfs/a.zip", "x"));
  assert.match(error.message, /gtfs\/a\.zip failed: request failed \(TimeoutError after 20ms\)/);
  assert.equal(one.calls.length, 3, "a timeout is retried");
  assert.ok(one.calls.every((c) => c.signal.aborted), "each timed-out request is aborted");

  // The budget covers every upload made by one instance; the status record keeps a small allowance.
  const two = stuck();
  // A frozen clock, so each timed-out request costs exactly its limit.
  const budgeted = createR2Put({ env, fetchImpl: two.fetchImpl, sleep: noSleep, clock: () => 0, timeoutMs: 40, budgetMs: 60, statusFloorMs: 10 });
  const failed = async (key) => (await rejection(budgeted(key, "x"))).message;
  assert.match(await failed("gtfs/a.zip"), /TimeoutError after 40ms/);
  assert.equal(two.calls.length, 1, "no retry without budget for the wait");
  assert.match(await failed("gtfs/b.zip"), /TimeoutError after 20ms/, "the next upload gets only what is left");
  assert.match(await failed("gtfs/c.zip"), /time budget of 60ms for this run is used up/);
  assert.equal(two.calls.length, 2, "no request once the budget is used up");
  assert.match(await failed(REFRESH_STATUS_BLOB_PATH), /TimeoutError after 10ms/);
  assert.equal(two.calls.length, 3, "the status record still gets one attempt");

  // The cron's numbers fit inside api/health.js's maxDuration with room for the Blob writes.
  // One per city, the final one, and one rewrite of a failed final one.
  const statusWrites = 2 + STANDALONE.length + SHARED_GROUPS.flatMap((g) => g.cities).length;
  const worstMs = CRON_R2_LIMITS.budgetMs + statusWrites * CRON_R2_LIMITS.statusFloorMs;
  const maxDurationMs = 1000 * JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")).functions["api/health.js"].maxDuration;
  assert.ok(worstMs <= maxDurationMs / 3, `cron R2 worst case ${worstMs}ms is too close to ${maxDurationMs}ms`);
  assert.ok(CRON_R2_LIMITS.timeoutMs < CRON_R2_LIMITS.budgetMs);
  assert.match(readFileSync(new URL("../api/health.js", import.meta.url), "utf8"), /r2Limits: CRON_R2_LIMITS/);

  // createGtfsPut applies the limits it is given.
  const three = stuck();
  const realFetch = globalThis.fetch;
  globalThis.fetch = three.fetchImpl;
  try {
    const limited = createGtfsPut({
      blobPut: async () => assert.fail("Blob must not be written"),
      env: { ...env, GTFS_STORE: "both" },
      r2Limits: { timeoutMs: 20, budgetMs: 20 },
    });
    assert.match((await rejection(limited("gtfs/a.zip", "x"))).message, /TimeoutError after 20ms/);
    assert.match(limited.storeError, /write to r2 store failed/);
  } finally {
    globalThis.fetch = realFetch;
  }

  // A whole refresh run whose only city would succeed: the stuck R2 alone fails it.
  const blobWrites = [];
  const runPut = createGtfsPut({
    env: { ...env, GTFS_STORE: "both" },
    blobPut: async (pathname, body) => (blobWrites.push({ pathname, body }), { url: pathname }),
    r2Put: createR2Put({ env, fetchImpl: stuck().fetchImpl, sleep: noSleep, timeoutMs: 20, budgetMs: 40, statusFloorMs: 10 }),
  });
  const report = await within(2000, refreshOneCity(runPut));
  assert.equal(report.succeeded, 1);
  assert.equal(report.failed, 0);
  assert.equal(report.ok, false, "a stuck R2 fails the run");
  assert.match(report.storeError, /_refresh-status\.json.*TimeoutError/);
  assert.ok(blobWrites.length > 0, "the status record still reaches Blob");
  for (const write of blobWrites) {
    assert.equal(write.pathname, REFRESH_STATUS_BLOB_PATH);
    assert.equal(JSON.parse(write.body).ok, false);
  }
}

// 5b. No stored status record claims success once a store write has failed.
{
  // `fails(n)`: whether the n-th status write to that store (from 1) is refused.
  // The city is unchanged, so write 1 is the mid-run record and write 2 the final one.
  const run = async ({ store = "both", r2Fails = () => false, blobFails = () => false, changed = false } = {}) => {
    const make = (fails, failZip) => {
      const stored = [];
      let writes = 0;
      const put = async (pathname, body) => {
        if (pathname === REFRESH_STATUS_BLOB_PATH) {
          writes += 1;
          if (fails(writes)) throw new Error("refused");
          stored.push(JSON.parse(body));
        } else if (failZip) {
          throw new Error("refused");
        }
        return { url: pathname };
      };
      return { put, stored, last: () => stored.at(-1), writes: () => writes };
    };
    const r2 = make(r2Fails);
    const blob = make(blobFails, changed === "blob-zip-fails");
    const storeEnv = { GTFS_STORE: store, NEXT_TRAIN_GTFS_BLOB_BASE: "https://pub-test.r2.dev/gtfs" };
    const putImpl = createGtfsPut({ env: storeEnv, blobPut: blob.put, r2Put: r2.put });
    const report = await refreshOneCity(putImpl, { changed: Boolean(changed) });
    return { report, r2, blob };
  };
  const failedOn = (record, name) => {
    assert.equal(record.ok, false, "a stored record claims success");
    assert.match(record.storeError, new RegExp(`write to ${name} store failed`));
  };

  const healthy = await run();
  assert.equal(healthy.report.ok, true, "control: the city succeeds on healthy stores");
  assert.equal(healthy.blob.writes(), 2, "no rewrite when nothing failed");
  assert.equal(healthy.blob.last().ok, true);

  // Only the final R2 status write (and its rewrite) fails.
  const last = await run({ r2Fails: (n) => n >= 2 });
  assert.equal(last.report.ok, false);
  failedOn(last.blob.last(), "r2");
  assert.match(last.blob.last().storeError, /_refresh-status\.json/);
  assert.ok(last.blob.stored.slice(1).every((r) => r.ok === false), "Blob never took an ok:true final record");
  // Only `ok` and `storeError` differ from a healthy record.
  const { ok, storeError, ranAt, ...rest } = last.blob.last();
  const { ok: _ok, ranAt: _ranAt, ...expected } = healthy.blob.last();
  assert.deepEqual(rest, expected);

  // A passing failure: the rewrite reaches R2 too, replacing its mid-run ok:true record.
  const once = await run({ r2Fails: (n) => n === 2 });
  failedOn(once.r2.last(), "r2");
  failedOn(once.blob.last(), "r2");

  // R2 took the final record before Blob refused it.
  for (const blobFails of [(n) => n === 2, (n) => n >= 2]) {
    const r = await run({ blobFails });
    assert.equal(r.report.ok, false);
    failedOn(r.r2.last(), "blob");
  }

  const zip = await run({ changed: "blob-zip-fails" });
  assert.equal(zip.report.failed, 1);
  failedOn(zip.r2.last(), "blob");
  failedOn(zip.blob.last(), "blob");

  const r2Only = await run({ store: "r2", r2Fails: (n) => n === 2 });
  assert.equal(r2Only.report.ok, false);
  failedOn(r2Only.r2.last(), "r2");
  assert.equal(r2Only.blob.writes(), 0);

  // Blob only: as before, one attempt per write and the response is unaffected.
  const blobOnly = await run({ store: "blob", blobFails: (n) => n === 2 });
  assert.equal(blobOnly.report.ok, true);
  assert.equal(blobOnly.report.storeError, undefined);
  assert.equal(blobOnly.blob.writes(), 2);
}

// 6. The copy: object list from code, and it goes red on a mismatch.
{
  const cities = listSnapshotCities();
  for (const city of ["melbourne", "melbourne-vline", "sydney", "brisbane", "goteborg", "malmo"]) {
    assert.ok(cities.includes(city), `copy list is missing ${city}`);
  }
  assert.ok(listObjects(cities).some((o) => o.key === "gtfs/_refresh-status.json"));

  const objects = listObjects(["a"]);
  const run = async ({ corrupt = false, sourceStatus = {} } = {}) => {
    const store = new Map();
    const fetchImpl = async (url) => {
      const { origin, pathname } = new URL(url);
      if (url.startsWith(GTFS_DEFAULT_BLOB_BASE)) {
        const name = pathname.split("/").pop();
        return new Response(`data:${name}`, { status: sourceStatus[name] ?? 200 });
      }
      assert.equal(origin, "https://pub-test.r2.dev", "verification reads the R2 public base");
      return new Response(corrupt ? "tampered" : store.get(pathname.slice(1)));
    };
    const putImpl = async (key, body) => (store.set(key, body), { url: key });
    return copySnapshots({ objects, env, fetchImpl, putImpl, log: () => {} });
  };
  const good = await run();
  assert.equal(good.ok, true);
  assert.equal(good.counts.copied, 3);
  const bad = await run({ corrupt: true });
  assert.equal(bad.ok, false, "hash mismatch must fail the run");
  assert.equal(bad.counts.mismatch, 3);
  const gap = await run({ sourceStatus: { "a.json": 404 } });
  assert.equal(gap.ok, true, "a missing manifest is reported, not fatal");
  assert.equal(gap.counts.missing, 1);
  const noZip = await run({ sourceStatus: { "a.zip": 404 } });
  assert.equal(noZip.ok, false, "a missing zip fails the run");
  assert.deepEqual(noZip.missingZips, ["gtfs/a.zip"]);
  // ...even when other zips were copied.
  const two = listObjects(["a", "b"]);
  const partial = await copySnapshots({
    objects: two,
    dryRun: true,
    env,
    fetchImpl: async (url) => new Response(null, { status: url.includes("/b.zip") ? 404 : 200 }),
    log: () => {},
  });
  assert.equal(partial.ok, false, "one missing zip among several fails the run");
  assert.equal((await run({ sourceStatus: { "a.zip": 403 } })).ok, false, "a suspended store is not 'missing'");
}

console.log("gtfs-r2-put-gate: PASS");
