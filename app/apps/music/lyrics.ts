import { fetchTextWithUserAgent } from "../../util/http";

/**
 * Song lyrics from LRCLIB (lrclib.net: free, no key), synced to the second when
 * it has them. The phone's music players don't share their lyrics with other
 * apps, so the song's title, artist, album and length are sent there to find them.
 */
const LRCLIB_URL = "https://lrclib.net/api/get";
const REQUEST_TIMEOUT_MS = 10_000;
const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60_000;
/** Songs whose lyrics are kept (looked up once each). */
const CACHE_LIMIT = 30;

/** A synced line: from `atMs` into the song. */
export type LyricLine = { atMs: number; text: string };
/** Synced lines when there are some, else the plain text's lines; none means none were found. */
export type Lyrics = { synced: LyricLine[]; plain: string[] };

const cache = new Map<string, Promise<Lyrics>>();

export function songKey(title: string, artist: string): string {
  return `${artist}\u0000${title}`.toLowerCase();
}

/** The song's lyrics, looked up once per song (failures are retried on the next ask). */
export function lyricsFor(title: string, artist: string, album: string, durationMs: number): Promise<Lyrics> {
  const key = songKey(title, artist);
  const cached = cache.get(key);
  if (cached) return cached;
  const params = [
    `track_name=${encodeURIComponent(title)}`,
    `artist_name=${encodeURIComponent(artist)}`,
    ...(album ? [`album_name=${encodeURIComponent(album)}`] : []),
    ...(durationMs > 0 ? [`duration=${Math.round(durationMs / MS_PER_SECOND)}`] : []),
  ].join("&");
  const request = fetchTextWithUserAgent(`${LRCLIB_URL}?${params}`, { timeoutMs: REQUEST_TIMEOUT_MS }).then(async (response) => {
    if (response.status === 404) return { synced: [], plain: [] };
    if (!response.ok) throw new Error(`Lyrics lookup failed (${response.status})`);
    const body = await response.json<{ syncedLyrics?: string | null; plainLyrics?: string | null }>();
    return { synced: parseLrc(body.syncedLyrics ?? ""), plain: (body.plainLyrics ?? "").split("\n").map((line) => line.trim()) };
  });
  request.catch(() => cache.delete(key));
  cache.set(key, request);
  while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  return request;
}

/** "[01:23.45] words" lines, in time order. Lines without a time are skipped. */
export function parseLrc(text: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const raw of text.split("\n")) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!stamps.length) continue;
    const words = raw.replace(/\[[^\]]*\]/g, "").trim();
    for (const stamp of stamps) {
      lines.push({ atMs: Math.round(Number(stamp[1]) * MS_PER_MINUTE + Number(stamp[2]) * MS_PER_SECOND), text: words });
    }
  }
  return lines.sort((a, b) => a.atMs - b.atMs);
}

/** The index of the line playing at `positionMs` (-1 before the first). */
export function currentLyricIndex(lines: readonly LyricLine[], positionMs: number): number {
  let low = 0, high = lines.length - 1, found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (lines[middle]!.atMs <= positionMs) { found = middle; low = middle + 1; } else high = middle - 1;
  }
  return found;
}
