/**
 * docs/jim-brief-adelaide-gate-overnight-direction.md: which Belair-line (BEL) trips on a board
 * count as "a real, departable trip exists" evidence for the #439 matching-bug assertion.
 * Deliberately uses raw route + destination text, NOT tripMatchesMarketingChip /
 * isTerminatingAtStation (the functions under test).
 */
const HUB_DESTINATION = /^\s*(city|adelaide|adelaide railway station)\s*$/i;

export function isHubBoundDestination(destination) {
  return HUB_DESTINATION.test(String(destination || ""));
}

/**
 * @param {Array<{routeShortName?:string,destination?:string,liveDeparture?:string,cancelled?:boolean}>} trips
 * @param {"hub"|"outbound"} direction chip direction being asserted
 * @param {Date} now
 */
export function departableBelairTrips(trips, direction, now = new Date()) {
  return trips.filter((trip) => {
    if (String(trip.routeShortName || "").toUpperCase() !== "BEL") return false;
    if (trip.cancelled) return false;
    const hub = isHubBoundDestination(trip.destination);
    if (direction === "hub" ? !hub : hub) return false;
    const dep = Date.parse(trip.liveDeparture || "");
    return Number.isFinite(dep) && dep >= now.getTime();
  });
}
