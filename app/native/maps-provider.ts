/**
 * Which maps service Navigate uses: Google when its key is set (routes,
 * search and public transport), else Mapbox. The map image itself still comes
 * from Mapbox only (fetchStaticMapGray), so with just a Google key Navigate
 * shows directions without the map picture.
 */
import { fetchRoute as mapboxRoute, geocodeForward as mapboxGeocode, isMapboxConfigured, type GeocodeCandidate, type Route, type RouteProfile } from "./mapbox";
import { googleGeocode, googleRoute, googleRoutes, isGoogleMapsConfigured } from "./google-maps";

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
