/**
 * Pure parts of the Google Maps client (no NativeScript): request bodies and
 * response parsing for the Routes API (computeRoutes, including public
 * transport) and Places text search, into the shapes Navigate already uses
 * for Mapbox (see mapbox.ts Route / GeocodeCandidate).
 */
import type { GeocodeCandidate, Route, RouteProfile, RouteStep } from "./mapbox";

/** Earth radius for straight-line distances, meters. */
const EARTH_RADIUS_M = 6_371_000;
/** Places text search prefers results within this radius of the user. */
export const PLACES_BIAS_RADIUS_M = 50_000;

export const ROUTES_FIELD_MASK = [
  "routes.description",
  "routes.distanceMeters",
  "routes.duration",
  "routes.polyline.encodedPolyline",
  "routes.legs.steps.distanceMeters",
  "routes.legs.steps.staticDuration",
  "routes.legs.steps.startLocation",
  "routes.legs.steps.navigationInstruction",
  "routes.legs.steps.travelMode",
  "routes.legs.steps.transitDetails",
].join(",");

export const PLACES_FIELD_MASK = "places.displayName,places.formattedAddress,places.location";

type LatLon = { longitude: number; latitude: number };

const TRAVEL_MODES: Record<RouteProfile, string> = {
  driving: "DRIVE",
  walking: "WALK",
  cycling: "BICYCLE",
  transit: "TRANSIT",
};

export function routesRequestBody(origin: LatLon, destination: LatLon, profile: RouteProfile): object {
  const waypoint = (point: LatLon) => ({ location: { latLng: { latitude: point.latitude, longitude: point.longitude } } });
  return {
    origin: waypoint(origin),
    destination: waypoint(destination),
    travelMode: TRAVEL_MODES[profile],
    languageCode: "en",
    // Several routes to choose from (Navigate lists them before guiding).
    computeAlternativeRoutes: true,
  };
}

export function placesRequestBody(query: string, proximity: LatLon | null, limit: number): object {
  return {
    textQuery: query,
    pageSize: limit,
    languageCode: "en",
    ...(proximity ? {
      locationBias: { circle: { center: { latitude: proximity.latitude, longitude: proximity.longitude }, radius: PLACES_BIAS_RADIUS_M } },
    } : {}),
  };
}

/** Google's encoded polyline (precision 5) as [lon, lat] pairs. */
export function decodePolyline(encoded: string): Array<[number, number]> {
  const points: Array<[number, number]> = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  const next = (): number | null => {
    let result = 0;
    let shift = 0;
    for (;;) {
      if (index >= encoded.length) return null;
      const byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
      if (byte < 0x20) break;
    }
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    const dLat = next();
    const dLon = next();
    if (dLat === null || dLon === null) break;
    lat += dLat;
    lon += dLon;
    points.push([lon / 1e5, lat / 1e5]);
  }
  return points;
}

/** "929s" -> 929. */
export function parseDurationSec(value: unknown): number {
  const match = /^(\d+(?:\.\d+)?)s$/.exec(String(value ?? ""));
  return match ? Number(match[1]) : 0;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function latLonOf(location: any): [number, number] | null {
  const lat = finite(location?.latLng?.latitude);
  const lon = finite(location?.latLng?.longitude);
  return lat === null || lon === null ? null : [lon, lat];
}

/** Google maneuver -> the Mapbox type and modifier the turn glyphs draw. */
export function maneuverFor(maneuver: string): { type: string; modifier: string } {
  const side = maneuver.endsWith("_LEFT") ? "left" : maneuver.endsWith("_RIGHT") ? "right" : "";
  if (maneuver === "DEPART") return { type: "depart", modifier: "straight" };
  if (maneuver.startsWith("ROUNDABOUT")) return { type: "roundabout", modifier: side || "straight" };
  if (maneuver.startsWith("UTURN")) return { type: "turn", modifier: "uturn" };
  if (maneuver.startsWith("TURN_SHARP")) return { type: "turn", modifier: `sharp ${side}` };
  if (maneuver.startsWith("TURN_SLIGHT") || maneuver.startsWith("RAMP") || maneuver.startsWith("FORK")) {
    return { type: "turn", modifier: side ? `slight ${side}` : "straight" };
  }
  if (maneuver.startsWith("TURN")) return { type: "turn", modifier: side || "straight" };
  return { type: "continue", modifier: "straight" };
}

/** "Take U2 toward U Ruhleben (Berlin) at 12:20 PM, 7 stops, get off at Potsdamer Platz". */
export function transitInstruction(details: any): string {
  const line = details?.transitLine ?? {};
  const name = String(line.nameShort || line.name || line.vehicle?.name?.text || "transit").trim();
  const parts = [`Take ${name}`];
  if (details?.headsign) parts[0] += ` toward ${String(details.headsign).trim()}`;
  const boarding = String(details?.stopDetails?.departureStop?.name ?? "").trim();
  if (boarding) parts[0] += ` from ${boarding}`;
  // Google puts a narrow no-break space before AM/PM; the glasses fonts may lack it.
  const departs = String(details?.localizedValues?.departureTime?.time?.text ?? "").replace(/\s/g, " ").trim();
  if (departs) parts[0] += ` at ${departs}`;
  const stops = finite(details?.stopCount);
  if (stops !== null) parts.push(`${stops} stop${stops === 1 ? "" : "s"}`);
  const arrival = String(details?.stopDetails?.arrivalStop?.name ?? "").trim();
  if (arrival) parts.push(`get off at ${arrival}`);
  return parts.join(", ");
}

/** The first route of a computeRoutes response, as Navigate's Route; throws when there is none. */
export function parseGoogleRoute(body: any): Route {
  return parseGoogleRoutes(body)[0]!;
}

/** Every route of a computeRoutes response (best first) that parses; throws when there is none. */
export function parseGoogleRoutes(body: any): Route[] {
  const raw: any[] = Array.isArray(body?.routes) ? body.routes : [];
  if (!raw.length) throw new Error("Google found no route.");
  const routes: Route[] = [];
  let firstError: unknown = null;
  for (const route of raw) {
    try {
      routes.push(parseOneRoute(route));
    } catch (error) {
      firstError ??= error;
    }
  }
  if (!routes.length) throw firstError;
  return routes;
}

/** "U2 › Bus 100 · leaves 12:20" for transit (its lines in order); "via A9" otherwise. */
export function routeSummary(route: any): string {
  const lines: string[] = [];
  let departs = "";
  for (const leg of route?.legs ?? []) {
    for (const step of leg?.steps ?? []) {
      const details = step?.transitDetails;
      if (!details) continue;
      const line = details.transitLine ?? {};
      lines.push(String(line.nameShort || line.name || line.vehicle?.name?.text || "transit").trim());
      departs ||= String(details.localizedValues?.departureTime?.time?.text ?? "").replace(/\s/g, " ").trim();
    }
  }
  if (lines.length) return `${lines.join(" › ")}${departs ? ` · leaves ${departs}` : ""}`;
  const description = String(route?.description ?? "").trim();
  return description ? `via ${description}` : "";
}

function parseOneRoute(route: any): Route {
  const coordinates = decodePolyline(String(route.polyline?.encodedPolyline ?? ""));
  if (coordinates.length < 2) throw new Error("Google returned an empty route.");
  const steps: RouteStep[] = [];
  for (const leg of route.legs ?? []) {
    for (const step of leg.steps ?? []) {
      const transit = step?.transitDetails;
      const raw = String(step?.navigationInstruction?.instructions ?? "");
      // The first line is the instruction; later lines are hints ("Destination will be on the left").
      const instruction = transit ? transitInstruction(transit) : raw.split("\n")[0]!.trim();
      if (!instruction) continue;
      const maneuver = transit ? { type: "transit", modifier: "straight" } : maneuverFor(String(step?.navigationInstruction?.maneuver ?? ""));
      steps.push({
        distanceMeters: finite(step?.distanceMeters) ?? 0,
        durationSec: parseDurationSec(step?.staticDuration),
        name: transit ? String(transit.transitLine?.nameShort ?? transit.transitLine?.name ?? "") : "",
        instruction,
        maneuverType: maneuver.type,
        maneuverModifier: maneuver.modifier,
        exit: null,
        location: latLonOf(step?.startLocation) ?? coordinates[0]!,
      });
    }
  }
  if (!steps.length) throw new Error("Google returned a route without steps.");
  // Mapbox ends with an arrive step, which Navigate's follower and glyphs expect.
  steps.push({
    distanceMeters: 0,
    durationSec: 0,
    name: "",
    instruction: "You have arrived",
    maneuverType: "arrive",
    maneuverModifier: "straight",
    exit: null,
    location: coordinates[coordinates.length - 1]!,
  });
  return {
    distanceMeters: finite(route.distanceMeters) ?? 0,
    durationSec: parseDurationSec(route.duration),
    coordinates,
    steps,
    summary: routeSummary(route),
  };
}

function haversine(a: LatLon, b: LatLon): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function parseGooglePlaces(body: any, proximity: LatLon | null): GeocodeCandidate[] {
  const candidates: GeocodeCandidate[] = [];
  for (const place of Array.isArray(body?.places) ? body.places : []) {
    const latitude = finite(place?.location?.latitude);
    const longitude = finite(place?.location?.longitude);
    if (latitude === null || longitude === null) continue;
    candidates.push({
      name: String(place?.displayName?.text ?? "").trim() || "(unnamed)",
      placeFormatted: String(place?.formattedAddress ?? "").trim(),
      longitude,
      latitude,
      distanceMeters: proximity ? Math.round(haversine(proximity, { latitude, longitude })) : null,
    });
  }
  return candidates;
}
