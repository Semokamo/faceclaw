/**
 * Where a band gesture's time goes, for finding what makes the glasses feel slow: each
 * gesture's time from reaching the app to being on the glasses, in stages, and the moments
 * the app's thread stood still (stalls). Read as a report on the phone (Settings > Gesture
 * timing). Only the latest are kept.
 *
 * Stages, each in ms after the gesture reached the app:
 * - dispatched: handed on (a tap first waits to see whether a double tap follows);
 * - handled: the shell or app finished acting on it;
 * - drawn: the next frame after it was painted;
 * - sent: that frame was handed to the glasses (the shell's: confirmed received).
 */

export type GestureStage = "dispatched" | "handled" | "drawn" | "sent";
export type GestureTiming = { name: string; at: number; stages: Partial<Record<GestureStage, number>> };
type Stall = { at: number; ms: number };

const MAX_GESTURES = 300;
const MAX_STALLS = 300;
/** A frame painted this long after a gesture was handled no longer counts as its frame. */
const FRAME_WINDOW_MS = 2000;
/** The stall check's tick, and how late a tick must be to count as a stall. */
const STALL_TICK_MS = 100;
const STALL_MIN_MS = 150;
/** Gestures listed one by one at the end of the report. */
const REPORT_RECENT = 40;
const PERCENT = 100;
const P90 = 0.9;
const MS_PER_MINUTE = 60_000;
const STALL_REPORT_MINUTES = 30;

const gestures: GestureTiming[] = [];
const stalls: Stall[] = [];
let stallTimer: ReturnType<typeof setInterval> | null = null;
let lastTickAt = 0;

/** A gesture reached the app: start its timing. */
export function gestureReceived(name: string, now = Date.now()): GestureTiming {
  startStallWatch();
  const timing: GestureTiming = { name, at: now, stages: {} };
  gestures.push(timing);
  if (gestures.length > MAX_GESTURES) gestures.shift();
  return timing;
}

/** Record a stage of a gesture (the first time only). */
export function gestureStage(timing: GestureTiming | null | undefined, stage: GestureStage, now = Date.now()): void {
  if (!timing || timing.stages[stage] !== undefined) return;
  timing.stages[stage] = Math.max(0, now - timing.at);
}

/** A frame was painted: the gestures it answers (handled, not yet drawn, recent). */
export function gestureFrameDrawn(now = Date.now()): GestureTiming[] {
  const answered: GestureTiming[] = [];
  for (let i = gestures.length - 1; i >= 0; i--) {
    const timing = gestures[i]!;
    if (now - timing.at > FRAME_WINDOW_MS + (timing.stages.handled ?? 0)) break;
    if (timing.stages.handled === undefined || timing.stages.drawn !== undefined) continue;
    gestureStage(timing, "drawn", now);
    answered.push(timing);
  }
  return answered;
}

/** That frame reached the glasses link. */
export function gestureFrameSent(answered: GestureTiming[], now = Date.now()): void {
  for (const timing of answered) gestureStage(timing, "sent", now);
}

/** Notice when the app's thread is blocked: a tick that comes late is a stall. */
function startStallWatch(): void {
  if (stallTimer !== null) return;
  lastTickAt = Date.now();
  stallTimer = setInterval(() => {
    const now = Date.now();
    const late = now - lastTickAt - STALL_TICK_MS;
    lastTickAt = now;
    if (late < STALL_MIN_MS) return;
    stalls.push({ at: now - late, ms: late });
    if (stalls.length > MAX_STALLS) stalls.shift();
  }, STALL_TICK_MS);
}

/** Forget everything; the stall check stops until the next gesture. */
export function clearGestureTimings(): void {
  gestures.length = 0;
  stalls.length = 0;
  if (stallTimer !== null) clearInterval(stallTimer);
  stallTimer = null;
}

export function gestureTimingCount(): number {
  return gestures.length;
}

function percentile(values: number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))]!;
}

function clock(ms: number): string {
  const date = new Date(ms);
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

/** One line per measured step: how many, median, 90th percentile, worst. */
function stepLine(label: string, values: number[]): string {
  if (!values.length) return `${label}: none`;
  return `${label}: n=${values.length} median ${percentile(values, 0.5)} ms · p90 ${percentile(values, P90)} ms · max ${Math.max(...values)} ms`;
}

function between(from: GestureStage | "received", to: GestureStage): number[] {
  const values: number[] = [];
  for (const { stages } of gestures) {
    const start = from === "received" ? 0 : stages[from];
    const end = stages[to];
    if (start !== undefined && end !== undefined) values.push(end - start);
  }
  return values;
}

/** The report: totals per step, the stalls, then the latest gestures one by one. */
export function gestureTimingReport(now = Date.now()): string {
  const lines = [`Gesture timing (${gestures.length} gestures)`, ""];
  lines.push(stepLine("Total, reached app → on glasses link", between("received", "sent")));
  lines.push(stepLine("Waiting (tap held for a double tap)", between("received", "dispatched")));
  lines.push(stepLine("Acting (shell or app)", between("dispatched", "handled")));
  lines.push(stepLine("Until the next frame was painted", between("handled", "drawn")));
  lines.push(stepLine("Sending the frame", between("drawn", "sent")));
  const unanswered = gestures.filter((timing) => timing.stages.handled !== undefined && timing.stages.drawn === undefined).length;
  if (gestures.length) lines.push(`Handled but no frame followed: ${Math.round((unanswered * PERCENT) / gestures.length)}%`);
  const recentStalls = stalls.filter((stall) => now - stall.at <= STALL_REPORT_MINUTES * MS_PER_MINUTE);
  lines.push("", `App stalls (thread blocked ≥ ${STALL_MIN_MS} ms), last ${STALL_REPORT_MINUTES} min: ${recentStalls.length}` +
    (recentStalls.length ? `, worst ${Math.max(...recentStalls.map((stall) => stall.ms))} ms` : ""));
  for (const stall of recentStalls.slice(-REPORT_RECENT)) lines.push(`  ${clock(stall.at)}  ${stall.ms} ms`);
  lines.push("", "Latest gestures (ms after reaching the app):");
  for (const timing of gestures.slice(-REPORT_RECENT).reverse()) {
    const parts = (["dispatched", "handled", "drawn", "sent"] as const)
      .map((stage) => (timing.stages[stage] === undefined ? `${stage} -` : `${stage} ${timing.stages[stage]}`));
    lines.push(`  ${clock(timing.at)}  ${timing.name}  ${parts.join(" · ")}`);
  }
  return lines.join("\n");
}
