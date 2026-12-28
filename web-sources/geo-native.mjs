import { Geolocation } from "@capacitor/geolocation";

function isIos() {
  return globalThis.Capacitor?.getPlatform?.() === "ios";
}

function isNativePlatform() {
  return Boolean(globalThis.Capacitor?.isNativePlatform?.());
}

function locationPermissionHelpMessage() {
  if (isIos()) {
    return "Location is off for this visit. Tap Near me and choose While Using the App, or open Settings → Next Train → Location. You can also pick a station below.";
  }
  return "Location permission is needed for Near me. Open Settings → Apps → Next Train → Location → Allow, or choose a station below.";
}

function locationServicesOffMessage() {
  if (isIos()) {
    return "Turn on Location Services in Settings → Privacy & Security → Location Services, then try Near me again — or choose a station below.";
  }
  return "Location services are off. Turn on Location in your phone settings, then try Near me again — or choose a station below.";
}

function aliasGranted(state) {
  return state === "granted" || state === "limited";
}

/**
 * Either alias is enough for Near me: an Android rider who chose Approximate has coarseLocation
 * granted and location not. Asking again would open the "change to precise" prompt unasked.
 */
function permissionGranted(status) {
  return aliasGranted(status?.location) || aliasGranted(status?.coarseLocation);
}

function permissionDenied(status) {
  const location = status?.location ?? status?.coarseLocation;
  return location === "denied" && !permissionGranted(status);
}

/**
 * Ensure Android/iOS shows the system location prompt before the first fix.
 * getCurrentPosition alone does not reliably prompt on first Near me open.
 */
let permissionPromise = null;

/**
 * ensureLocationPermission drops its own cache as soon as it settles, so there is never a stale
 * answer to clear. Dropping an in-flight one (a foreground event, as the system prompt closes)
 * would only let the next caller ask a second time.
 */
export function resetLocationPermissionCache() {}

const PERMISSION_POLL_MS = 1000;

/** Has the rider answered? Only a change from the state before we asked counts. */
function permissionAnswered(status, before) {
  const changed =
    status?.location !== before?.location || status?.coarseLocation !== before?.coarseLocation;
  return (
    changed &&
    (permissionGranted(status) ||
      permissionDenied(status) ||
      // Android's first "Don't allow".
      status?.location === "prompt-with-rationale")
  );
}

// A tap this soon after asking may have landed before the prompt was drawn.
const PERMISSION_REASK_MIN_MS = 2000;
let reaskStalledRequest = null;

/**
 * For a real tap on Near me only. The system prompt is modal, so a tap reaching the app means it
 * is gone and a request still outstanding is never going to settle: ask again. Callers already
 * waiting get the new request's answer. If a prompt were somehow still open, Android hands the
 * empty result to the older, abandoned call, so no error comes of it.
 */
export function recoverStalledPermissionRequest() {
  reaskStalledRequest?.();
}

/**
 * docs/jim-brief-first-launch-location-prompt.md: wait for the rider, however long that takes.
 * A second native request (or a position request, which asks for permission itself) while the
 * prompt is open fails one of them on Android, so there is no deadline here. The plugin's
 * promise has been seen not to settle, so checkPermissions is read alongside it: once the
 * permission has been answered, and the plugin has had one more interval, stop waiting on it.
 */
function requestPermissionUntilAnswered(before) {
  return new Promise((resolve, reject) => {
    let done = false;
    let timer = null;
    let answeredReads = 0;
    let baseline = before;
    let latest = 0;
    let askedAt = 0;
    const finish = (settle, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reaskStalledRequest = null;
      settle(value);
    };
    // Only the latest request's result counts.
    const ask = () => {
      const mine = ++latest;
      askedAt = Date.now();
      Geolocation.requestPermissions({ permissions: ["location", "coarseLocation"] }).then(
        (status) => mine === latest && finish(resolve, status),
        (error) => mine === latest && finish(reject, error)
      );
    };
    const poll = async () => {
      let status = null;
      try {
        status = await Geolocation.checkPermissions();
      } catch (error) {
        console.warn("[Geo] checkPermissions failed while waiting:", error);
      }
      if (done) return;
      // The check before asking failed: the first good read stands in for it.
      baseline = baseline ?? status;
      answeredReads = status && permissionAnswered(status, baseline) ? answeredReads + 1 : 0;
      if (answeredReads > 1) {
        finish(resolve, status);
        return;
      }
      timer = setTimeout(poll, PERMISSION_POLL_MS);
    };
    timer = setTimeout(poll, PERMISSION_POLL_MS);
    reaskStalledRequest = () => {
      if (Date.now() - askedAt < PERMISSION_REASK_MIN_MS) return;
      console.log("[Geo] Near me tapped with a request still outstanding; asking again");
      ask();
    };
    ask();
  });
}

export async function ensureLocationPermission() {
  if (permissionPromise) {
    return permissionPromise;
  }

  permissionPromise = (async () => {
    let status;
    try {
      status = await Geolocation.checkPermissions();
      console.log("[Geo] checkPermissions status:", JSON.stringify(status));
    } catch (e) {
      console.warn("[Geo] checkPermissions failed:", e);
      status = null;
    }

    if (permissionGranted(status)) {
      return { granted: true, status };
    }

    if (permissionDenied(status)) {
      console.log("[Geo] Permission denied by check");
      const error = new Error(locationPermissionHelpMessage());
      error.code = 1;
      throw error;
    }

    try {
      console.log("[Geo] Requesting permissions...");
      status = await requestPermissionUntilAnswered(status);
      console.log("[Geo] requestPermissions result:", JSON.stringify(status));
    } catch (error) {
      console.warn("[Geo] requestPermissions failed:", error);
      status = await Geolocation.checkPermissions();
    }

    if (!permissionGranted(status)) {
      await new Promise((r) => setTimeout(r, 1000));
      status = await Geolocation.checkPermissions();
      console.log("[Geo] Final check after delay:", JSON.stringify(status));
    }

    // Still "prompt" here means the request ended without a grant. Never fall through to
    // getCurrentPosition: it would open the prompt again under a running position deadline.
    if (!permissionGranted(status)) {
      console.log("[Geo] Final permission check failed:", JSON.stringify(status));
      const error = new Error(locationPermissionHelpMessage());
      error.code = 1;
      throw error;
    }

    return { granted: true, status };
  })();

  try {
    return await permissionPromise;
  } finally {
    permissionPromise = null;
  }
}

function mapGeolocationError(error) {
  if (!error) return;
  console.log("[Geo] mapGeolocationError raw:", JSON.stringify(error));

  const code = String(error?.code || "");
  const message = String(error?.message || error || "");
  const lower = message.toLowerCase();

  if (
    lower.includes("disabled") ||
    (lower.includes("location services") && lower.includes("off")) ||
    lower.includes("not enabled")
  ) {
    const disabled = new Error(locationServicesOffMessage());
    disabled.code = 2;
    disabled.cause = error;
    throw disabled;
  }

  if (
    Number(error?.code) === 1 ||
    lower.includes("denied") ||
    lower.includes("permission")
  ) {
    const denied = new Error(locationPermissionHelpMessage());
    denied.code = 1;
    denied.cause = error;
    throw denied;
  }

  if (
    code === "OS-PLUG-GLOC-0010" ||
    Number(error?.code) === 3 ||
    lower.includes("timeout") ||
    lower.includes("could not obtain location in time") ||
    lower.includes("location unavailable") ||
    lower.includes("timed out")
  ) {
    const timeout = new Error(
      isIos()
        ? "Couldn't get your location in time. On iPad, try Wi‑Fi, move near a window, or choose a station below."
        : "Couldn’t get your location in time. Turn on Location — or choose a station below."
    );
    timeout.code = 3;
    timeout.cause = error;
    throw timeout;
  }

  throw error;
}

function isEmulator() {
  const ua = String(navigator?.userAgent || "");
  return /sdk_gphone|emulator|Android SDK built for/i.test(ua);
}

function readPositionCoords(position) {
  if (!position) {
    return null;
  }

  const coords = position.coords ?? position;
  const latitude = coords?.latitude ?? position.latitude;
  const longitude = coords?.longitude ?? position.longitude;

  if (typeof latitude !== "number" || typeof longitude !== "number") {
    console.warn("[Geo] Invalid position shape:", JSON.stringify(position));
    return null;
  }

  return {
    latitude,
    longitude,
    speed: coords?.speed ?? position.speed ?? null,
  };
}

function withDeadline(promise, ms) {
  const budgetMs = Math.max(Number(ms) || 0, 1000);
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      setTimeout(() => {
        const error = new Error("Could not obtain location in time");
        error.code = 3;
        reject(error);
      }, budgetMs);
    }),
  ]);
}

async function readNavigatorPosition(options = {}) {
  if (!navigator.geolocation) {
    return null;
  }

  const timeout = options.timeout ?? 5000;
  const maximumAge = options.maximumAge ?? 60000;
  const enableHighAccuracy = Boolean(options.enableHighAccuracy);

  console.log("[Geo] navigator.geolocation attempt...");
  const position = await withDeadline(
    new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy,
        timeout,
        maximumAge: isEmulator() ? 0 : maximumAge,
      });
    }),
    timeout + 1000
  );

  const coords = readPositionCoords(position);
  if (!coords) {
    throw new Error("Geolocation returned an invalid position");
  }

  console.log("[Geo] navigator.geolocation success");
  return { coords };
}

function isAndroidNative() {
  return isNativePlatform() && globalThis.Capacitor?.getPlatform?.() === "android";
}

// docs/jim-brief-android-near-me-slow-location.md: Near me asks for maximumAge: 0 on open and
// resume so it never trusts a 45-60 s old fix. On Android that is a fresh-only
// FusedLocationProvider request, which indoors / on a cold provider can sit for the whole
// attempt budget (twice, low then high accuracy) while the cached station stays on screen.
// Since #450 removed the navigator.geolocation fallback there is nothing else to rescue it, so
// on Android we race the fresh request against a recent-fix read and take whichever lands first.
const ANDROID_QUICK_FIX_MAX_AGE_MS = 120_000;
const ANDROID_QUICK_FIX_TIMEOUT_MS = 2500;

// docs/jim-brief-android-near-me-561-followup.md: several callers ask for a position on open
// (Near me locate, the region hint, the relocate loop, and the quick/fresh race above), each
// issuing up to two native requests. On Android, share one in-flight native request between
// callers whose needs it satisfies: same accuracy, and an in-flight maximumAge no larger than
// the joiner's (so the result is never older than the joiner allows) and, unless the joiner
// itself wants a fresh-only fix, not a fresh-only one. A caller wanting a
// fresher fix than anything in flight issues its own. Android only — iOS is unchanged.
const inflightNative = [];

function nativeGetCurrentPosition(attempt) {
  const call = () =>
    Geolocation.getCurrentPosition({
      enableHighAccuracy: attempt.enableHighAccuracy,
      timeout: attempt.timeout,
      maximumAge: attempt.maximumAge,
    });
  if (!isAndroidNative()) {
    return call();
  }
  const match = inflightNative.find(
    (entry) =>
      entry.enableHighAccuracy === Boolean(attempt.enableHighAccuracy) &&
      entry.maximumAge <= attempt.maximumAge &&
      // A cache-tolerant caller must not join a fresh-only (maximumAge: 0) request: that one
      // can sit for its whole budget while a cached fix is available right now.
      (entry.maximumAge > 0 || attempt.maximumAge === 0) &&
      // The quick read exists to return a recent fix immediately, so it only shares another
      // request of exactly its own age, never a slower, fresher one.
      (!attempt.quick || entry.maximumAge === attempt.maximumAge)
  );
  if (match) {
    console.log(`[Geo] joining in-flight native request (maximumAge=${match.maximumAge})`);
    return match.promise;
  }
  const entry = {
    enableHighAccuracy: Boolean(attempt.enableHighAccuracy),
    maximumAge: attempt.maximumAge,
    promise: null,
  };
  entry.promise = Promise.resolve(call());
  inflightNative.push(entry);
  const drop = () => {
    const index = inflightNative.indexOf(entry);
    if (index !== -1) inflightNative.splice(index, 1);
  };
  entry.promise.then(drop, drop);
  return entry.promise;
}

async function readNativeAttempts(attempts) {
  let lastError = null;
  for (const attempt of attempts) {
    try {
      console.log(
        `[Geo] getCurrentPosition attempt: accuracy=${attempt.enableHighAccuracy}, timeout=${attempt.timeout}, maximumAge=${attempt.maximumAge}`
      );
      const position = await withDeadline(
        nativeGetCurrentPosition(attempt),
        attempt.timeout + 1000
      );

      const coords = readPositionCoords(position);
      if (!coords) {
        throw new Error("Geolocation returned an invalid position");
      }

      console.log("[Geo] getCurrentPosition success");
      return { coords };
    } catch (error) {
      console.warn(`[Geo] getCurrentPosition attempt failed:`, error.message || error);
      lastError = error;
    }
  }
  throw lastError ?? new Error("Could not obtain location in time");
}

/** First fulfilled promise wins; rejects with the first rejection's error only if all reject. */
function firstFulfilled(promises) {
  return new Promise((resolve, reject) => {
    let pending = promises.length;
    let firstError = null;
    for (const promise of promises) {
      promise.then(resolve, (error) => {
        firstError = firstError ?? error;
        pending -= 1;
        if (pending === 0) {
          reject(firstError);
        }
      });
    }
  });
}

export async function getCurrentPosition(options = {}) {
  const { status } = await ensureLocationPermission();
  // Android approximate-only: a high-accuracy request makes the plugin ask for Precise.
  const approximateOnly = isAndroidNative() && !aliasGranted(status?.location);

  const timeout = options.timeout ?? (isIos() ? 8000 : 5000);
  const maximumAge = options.maximumAge ?? 60000;
  const preferHighAccuracy = Boolean(options.enableHighAccuracy);

  // A cached fused fix returns in well under a second, so the first attempt stays
  // short. The GPS retry is what rescues a cold start where the network provider
  // has nothing, so it gets the longer budget.
  const nativeAttempts = preferHighAccuracy
    ? [
        { enableHighAccuracy: true, maximumAge, timeout },
        { enableHighAccuracy: false, maximumAge, timeout },
      ]
    : isEmulator()
      ? [
          { enableHighAccuracy: false, maximumAge: 0, timeout },
          {
            enableHighAccuracy: false,
            maximumAge: Math.max(maximumAge, 24 * 60 * 60 * 1000),
            timeout,
          },
          { enableHighAccuracy: true, maximumAge: 0, timeout },
        ]
      : [
          { enableHighAccuracy: false, maximumAge, timeout },
          { enableHighAccuracy: true, maximumAge, timeout: Math.max(timeout, 6000) },
        ];

  let lastError = null;
  try {
    const fresh = readNativeAttempts(
      approximateOnly
        ? nativeAttempts.map((attempt) => ({ ...attempt, enableHighAccuracy: false }))
        : nativeAttempts
    );
    // Only when the caller asked for maximumAge: 0 (open/resume). A caller that allows some
    // age (travel mode's 30 s relocate tick) gets exactly that age and no wider: a 2-minute-old
    // cached fix must never beat the fresh one for a rider who is moving.
    if (isAndroidNative() && maximumAge === 0) {
      const quick = readNativeAttempts([
        {
          enableHighAccuracy: false,
          maximumAge: ANDROID_QUICK_FIX_MAX_AGE_MS,
          timeout: ANDROID_QUICK_FIX_TIMEOUT_MS,
          quick: true,
        },
      ]);
      // Whichever lands first; the loser keeps running harmlessly (errors are consumed above).
      const winner = await firstFulfilled([
        quick.then((position) => ({ position, wasQuick: true })),
        fresh.then((position) => ({ position, wasQuick: false })),
      ]);
      // Refine: the quick fix may be up to 2 minutes old. If the fresh request lands later,
      // hand it to the caller once so it can swap to a different nearest station.
      if (winner.wasQuick && typeof options.onRefine === "function") {
        fresh.then(
          (position) => {
            try {
              options.onRefine(position);
            } catch (error) {
              console.warn("[Geo] onRefine failed:", error?.message || error);
            }
          },
          () => {}
        );
      }
      return winner.position;
    }
    return await fresh;
  } catch (error) {
    lastError = error;
  }

  // jim-brief-ios-webkit-location-prompt: never fall back to navigator.geolocation
  // inside the native shell — WKWebView treats it as a *second*, website-style
  // permission request layered on top of the native iOS/Android prompt the
  // Capacitor plugin above already drove. This fallback exists only for the
  // (non-native) web bundle path, where readNavigatorPosition is the real thing.
  if (!isNativePlatform() && navigator.geolocation) {
    try {
      return await readNavigatorPosition({
        enableHighAccuracy: preferHighAccuracy,
        timeout,
        maximumAge,
      });
    } catch (error) {
      console.warn("[Geo] navigator.geolocation failed:", error.message || error);
      lastError = error;
    }
  }

  mapGeolocationError(lastError);
}
