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
import { inspect } from "node:util";
import { createR2Put, signV4 } from "../lib/providers/gtfs/r2-put.js";
import { createGtfsPut, gtfsStore, missingStoreEnv } from "../lib/providers/gtfs/store-put.js";
import { GTFS_DEFAULT_BLOB_BASE } from "../lib/providers/gtfs/blob-fixtures.js";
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

// 5. The copy: object list from code, and it goes red on a mismatch.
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
  assert.equal((await run({ sourceStatus: { "a.zip": 403 } })).ok, false, "a suspended store is not 'missing'");
}

console.log("gtfs-r2-put-gate: PASS");
