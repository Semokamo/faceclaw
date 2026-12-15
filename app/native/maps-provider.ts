/**
 * Which maps service Navigate uses: Google when its key is set (routes,
 * search and public transport), else Mapbox. The map picture comes from Mapbox
 * when it is set up (it turns with you), else from Google (north up).
 */
import type { GrayImage } from "../graphics/image";
import { fetchRoute as mapboxRoute, fetchStaticMapGray, geocodeForward as mapboxGeocode, isMapboxConfigured, type GeocodeCandidate, type Route, type RouteProfile, type StaticMapCamera } from "./mapbox";
import { googleGeocode, googleRoute, googleRoutes, googleStaticMapGray, isGoogleMapsConfigured } from "./google-maps";

/** Whether Navigate can show a map picture (Mapbox or Google). */
export function canShowMap(): boolean {
  return isMapboxConfigured() || isGoogleMapsConfigured();
}

/** Whether the map picture can turn with you (Mapbox's can; Google's is north up). */
export function mapTurns(): boolean {
  return isMapboxConfigured();
}

/** The map picture, and which way is up on it (degrees; Google's is always north up). */
export async function fetchMapImage(options: {
  camera: StaticMapCamera;
  width: number;
  height: number;
  routePath?: Array<[number, number]>;
  /** False: no street names (Google's picture; Mapbox's style keeps them). */
  labels?: boolean;
}): Promise<{ image: GrayImage; bearingDeg: number; worldPixels: number }> {
  const zoom = options.camera.kind === "center" ? options.camera.zoom : 0;
  if (isMapboxConfigured()) {
    // Mapbox's static images use 512px tiles at the zoom given.
    return { image: await fetchStaticMapGray(options), bearingDeg: options.camera.kind === "center" ? options.camera.bearingDeg : 0, worldPixels: MAPBOX_TILE * Math.pow(2, zoom) };
  }
  // Google's: 256px tiles at the zoom rounded (googleStaticMapGray).
  return { image: await googleStaticMapGray(options), bearingDeg: 0, worldPixels: GOOGLE_TILE * Math.pow(2, Math.round(zoom)) };
}

const MAPBOX_TILE = 512;
const GOOGLE_TILE = 256;

type LatLon = { longitude: number; latitude: number };

export function isMapsConfigured(): boolean {
  return isGoogleMapsConfigured() || isMapboxConfigured();
}

/** Public transport needs Google. */
export function supportsTransit(): boolean {
  return isGoogleMapsConfigured();
}

export function geocodeForward(query: string, proximity: LatLon | null, limit = 5): Promise<GeocodeCandidate[]> {
  return isGoogleMapsConfigured() ? googleGeocode(query, proximity, limit) : mapboxGeocode(query, proximity, limit);
}

/** The suggested routes, best first: Google's alternatives, or Mapbox's one route. */
export async function fetchRoutes(origin: LatLon, destination: LatLon, profile: RouteProfile): Promise<Route[]> {
  if (isGoogleMapsConfigured()) return googleRoutes(origin, destination, profile);
  return [await fetchRoute(origin, destination, profile)];
}

export function fetchRoute(origin: LatLon, destination: LatLon, profile: RouteProfile): Promise<Route> {
  if (isGoogleMapsConfigured()) return googleRoute(origin, destination, profile);
  if (profile === "transit") return Promise.reject(new Error("Public transport needs a Google Maps key (Settings > API Keys)."));
  return mapboxRoute(origin, destination, profile);
}
