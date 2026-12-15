/**
 * Google Maps client for Navigate: Places text search (destination ->
 * coordinates) and the Routes API (route, steps, public transport). The key
 * lives in settings under GOOGLE_MAPS_KEY_SETTING_KEY (Settings > API Keys)
 * and is sent in a header, never in the URL. Parsing is in google-maps-core.ts.
 */
import { getStringSetting } from "./settings-store";
import { fetchWithUserAgent } from "../util/http";
import { encodePolyline, type GeocodeCandidate, type Route, type RouteProfile, type StaticMapCamera } from "./mapbox";
import { decodeImageBytes } from "./image-bytes";
import type { GrayImage } from "../graphics/image";
import {
  parseGooglePlaces,
  parseGoogleRoutes,
  placesRequestBody,
  PLACES_FIELD_MASK,
  routesRequestBody,
  ROUTES_FIELD_MASK,
} from "./google-maps-core";

/** Keep in sync with googleMapsApiKeySetting in app/ui/dashboard-settings.ts. */
export const GOOGLE_MAPS_KEY_SETTING_KEY = "maps.googleApiKey";
const ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes";
const PLACES_URL = "https://places.googleapis.com/v1/places:searchText";
const STATIC_MAP_URL = "https://maps.googleapis.com/maps/api/staticmap";
const FETCH_TIMEOUT_MS = 15_000;
/** Google's map image is at most this many pixels a side (without a premium plan). */
const STATIC_MAP_MAX_SIDE = 640;
/**
 * A dark map for the glasses: black ground, grey roads, white labels, transit lines kept;
 * shops and parks off. Navigate levels the image afterwards (levelMap).
 */
const STATIC_MAP_STYLES = [
  "element:geometry|color:0x000000",
  "element:labels.text.fill|color:0xffffff",
  "element:labels.text.stroke|color:0x000000",
  "element:labels.icon|visibility:off",
  "feature:poi|visibility:off",
  "feature:road|element:geometry|color:0x707070",
  "feature:road.highway|element:geometry|color:0x9a9a9a",
  "feature:transit.line|element:geometry|color:0x505050",
  "feature:water|element:geometry|color:0x1c1c1c",
  "feature:administrative|element:geometry|visibility:off",
];
const NO_LABELS_STYLE = "element:labels|visibility:off";
/** The route over the map: wide and light, as on the Mapbox map. */
const ROUTE_PATH_STYLE = "weight:6|color:0xffffffd9";

type LatLon = { longitude: number; latitude: number };

export function getGoogleMapsKey(): string {
  return (getStringSetting(GOOGLE_MAPS_KEY_SETTING_KEY, "") ?? "").trim();
}

export function isGoogleMapsConfigured(): boolean {
  return getGoogleMapsKey().length > 0;
}

/** A timeout by race, as in mapbox.ts: the phone's fetch() may not honor an abort signal. */
async function withTimeout<T>(request: Promise<T>, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out.`)), FETCH_TIMEOUT_MS);
  });
  try {
    return await Promise.race([request, timeout]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function postJson(url: string, fieldMask: string, body: object, what: string): Promise<any> {
  const response = await withTimeout(fetchWithUserAgent(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": getGoogleMapsKey(),
      "X-Goog-FieldMask": fieldMask,
    },
    body: JSON.stringify(body),
  }), what);
  const text = await withTimeout(response.text(), what);
  let parsed: any = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!response.ok) {
    const message = String(parsed?.error?.message ?? "").split("\n")[0];
    if (response.status === 403) throw new Error(`Google refused the key for ${what}${message ? `: ${message}` : ""}`);
    throw new Error(`${what} failed (${response.status})${message ? `: ${message}` : ""}`);
  }
  return parsed;
}

export async function googleGeocode(query: string, proximity: LatLon | null, limit: number): Promise<GeocodeCandidate[]> {
  const body = await postJson(PLACES_URL, PLACES_FIELD_MASK, placesRequestBody(query, proximity, limit), "Google search");
  return parseGooglePlaces(body, proximity);
}

/** The routes Google suggests, best first. */
export async function googleRoutes(origin: LatLon, destination: LatLon, profile: RouteProfile): Promise<Route[]> {
  const body = await postJson(ROUTES_URL, ROUTES_FIELD_MASK, routesRequestBody(origin, destination, profile), "Google directions");
  return parseGoogleRoutes(body);
}

export async function googleRoute(origin: LatLon, destination: LatLon, profile: RouteProfile): Promise<Route> {
  return (await googleRoutes(origin, destination, profile))[0]!;
}

/**
 * Google's map picture, in grey, north up (Google's map image doesn't turn). The Static
 * Maps API only takes its key in the URL; the request goes straight to Google over HTTPS.
 */
export async function googleStaticMapGray(options: {
  camera: StaticMapCamera;
  width: number;
  height: number;
  routePath?: Array<[number, number]>;
  /** False: no street names or other text (the 3D guidance map, where they'd smear). */
  labels?: boolean;
}): Promise<GrayImage> {
  const width = Math.max(1, Math.min(STATIC_MAP_MAX_SIDE, Math.round(options.width)));
  const height = Math.max(1, Math.min(STATIC_MAP_MAX_SIDE, Math.round(options.height)));
  const params: string[] = [`size=${width}x${height}`, "scale=1", "format=png", "maptype=roadmap"];
  if (options.camera.kind === "center") {
    params.push(`center=${options.camera.latitude.toFixed(6)},${options.camera.longitude.toFixed(6)}`);
    params.push(`zoom=${Math.round(options.camera.zoom)}`);
  }
  if (options.routePath && options.routePath.length >= 2) {
    params.push(`path=${encodeURIComponent(`${ROUTE_PATH_STYLE}|enc:${encodePolyline(options.routePath)}`)}`);
  }
  const styles = options.labels === false ? [...STATIC_MAP_STYLES, NO_LABELS_STYLE] : STATIC_MAP_STYLES;
  for (const style of styles) params.push(`style=${encodeURIComponent(style)}`);
  params.push(`key=${encodeURIComponent(getGoogleMapsKey())}`);
  const response = await withTimeout(fetchWithUserAgent(`${STATIC_MAP_URL}?${params.join("&")}`, {}), "Google map");
  if (!response.ok) {
    throw new Error(response.status === 403
      ? "Google refused the key for the map (turn on the Maps Static API for it)."
      : `Google map failed (HTTP ${response.status}).`);
  }
  const bytes = await withTimeout(response.arrayBuffer(), "Google map");
  const image = decodeImageBytes(bytes, width, height);
  if (!image) throw new Error("Failed to decode the Google map image.");
  return image;
}
