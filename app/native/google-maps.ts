/**
 * Google Maps client for Navigate: Places text search (destination ->
 * coordinates) and the Routes API (route, steps, public transport). The key
 * lives in settings under GOOGLE_MAPS_KEY_SETTING_KEY (Settings > API Keys)
 * and is sent in a header, never in the URL. Parsing is in google-maps-core.ts.
 */
import { getStringSetting } from "./settings-store";
import { fetchWithUserAgent } from "../util/http";
import type { GeocodeCandidate, Route, RouteProfile } from "./mapbox";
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
const FETCH_TIMEOUT_MS = 15_000;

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
