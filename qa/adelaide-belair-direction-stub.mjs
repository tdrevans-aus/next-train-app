/**
 * Network-free proof for the Adelaide gate's overnight direction filter
 * (docs/jim-brief-adelaide-gate-overnight-direction.md).
 */
import { departableBelairTrips } from "./helpers/adelaide-belair-trips.mjs";

function assert(c, m) { if (!c) throw new Error(m); }
const now = new Date("2026-12-10T17:00:00Z");
const future = new Date(now.getTime() + 20 * 60_000).toISOString();
const past = new Date(now.getTime() - 60_000).toISOString();
const bel = (destination, liveDeparture, extra = {}) => ({ routeShortName: "BEL", destination, liveDeparture, ...extra });

// (a) only outbound BEL trips: hub-bound chip has no evidence => skip
assert(departableBelairTrips([bel("Belair", future)], "hub", now).length === 0, "outbound-only board must yield no hub-bound evidence");
// (b) city-bound departable BEL trip => evidence (gate must fail on null next)
for (const d of ["City", "Adelaide", "Adelaide Railway Station"]) {
  assert(departableBelairTrips([bel(d, future)], "hub", now).length === 1, `city-bound "${d}" must count for hub direction`);
}
// departed / cancelled / non-BEL do not count
assert(departableBelairTrips([bel("City", past)], "hub", now).length === 0, "departed trip must not count");
assert(departableBelairTrips([bel("City", future, { cancelled: true })], "hub", now).length === 0, "cancelled trip must not count");
assert(departableBelairTrips([{ routeShortName: "GAW", destination: "City", liveDeparture: future }], "hub", now).length === 0, "non-BEL must not count");
// outbound chip counts only outbound trips
assert(departableBelairTrips([bel("Belair", future), bel("City", future)], "outbound", now).length === 1, "outbound direction counts only non-hub trips");
console.log("adelaide-belair-direction-stub: ok");
