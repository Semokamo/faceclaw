import { type InputEvent } from "./gestures";

/**
 * Which band gesture produced the input event being handled. Index double tap
 * and middle tap both arrive as "double-click" (back), but a few screens give
 * the index double tap a meaning of its own (write a message, switch
 * autocorrect), so the band notes each gesture here just before injecting it.
 */
export type BandGesture = "index-tap" | "index-double-tap" | "middle-tap" | "middle-double-tap";

/** An event this long after the noted gesture no longer counts as its. */
const MATCH_WINDOW_MS = 1_500;

let last: { gesture: BandGesture; atMs: number } | null = null;

export function noteBandGesture(gesture: BandGesture, atMs = Date.now()): void {
  last = { gesture, atMs };
}

/** The band gesture behind `event`, or null (the ring, the watch, or too long ago). */
export function bandGestureOf(event: InputEvent): BandGesture | null {
  if (!last || Math.abs(event.timestampMs - last.atMs) > MATCH_WINDOW_MS) return null;
  return last.gesture;
}

/** True for a double-click that was the band's index double tap, not a middle tap or the ring. */
export function isIndexDoubleTap(event: InputEvent): boolean {
  return event.type === "double-click" && bandGestureOf(event) === "index-double-tap";
}
