import { appleHealthAvailable, appleHealthHourlySteps, requestAppleHealthSteps } from "../native/apple-health";
import { getBooleanSetting } from "../native/settings-store";
import { type HealthSample, HOUR_MS } from "./health-types";

/**
 * Steps from Apple Health (the iPhone's and a paired Watch's count) in place of
 * the ring's, where the phone has them: hourly buckets for the day being shown,
 * refreshed at most every REFRESH_MS. The ring's other metrics are untouched.
 */
const REFRESH_MS = 5 * 60_000;
/** Turned off in the phone's Health settings to go back to the ring's steps. */
export const APPLE_STEPS_KEY = "health.appleSteps";

let cached: { dayStartMs: number; samples: HealthSample[]; fetchedAt: number } | null = null;
let asked = false;
let loading = false;
let lastError = "";
const listeners = new Set<() => void>();

export function appleStepsEnabled(): boolean {
  return appleHealthAvailable() && getBooleanSetting(APPLE_STEPS_KEY, true);
}

/** Why Apple Health steps aren't showing, or "" (for a status line). */
export function appleStepsProblem(): string {
  return lastError;
}

export function onAppleStepsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * The day's samples with the ring's steps replaced by Apple Health's, once they
 * have loaded; until then (or without Apple Health) the samples as they are.
 * Starts a refresh when the cache is old; listeners hear when it lands.
 */
export function withAppleSteps(samples: readonly HealthSample[], dayStartMs: number): HealthSample[] {
  if (!appleStepsEnabled()) return [...samples];
  if (!cached || cached.dayStartMs !== dayStartMs || Date.now() - cached.fetchedAt > REFRESH_MS) void refresh(dayStartMs);
  if (!cached || cached.dayStartMs !== dayStartMs) return [...samples];
  return [...samples.filter((sample) => sample.metric !== "steps"), ...cached.samples];
}

async function refresh(dayStartMs: number): Promise<void> {
  if (loading) return;
  loading = true;
  try {
    if (!asked) {
      asked = true;
      await requestAppleHealthSteps();
    }
    const hours = await appleHealthHourlySteps(dayStartMs);
    cached = {
      dayStartMs,
      fetchedAt: Date.now(),
      samples: hours.map(({ startMs, steps }) => ({ metric: "steps", startMs, spanMs: HOUR_MS, min: steps, max: steps, avg: steps, total: steps })),
    };
    lastError = "";
  } catch (error) {
    lastError = `Apple Health: ${String((error as Error)?.message ?? error)}`;
    // Try again on the next refresh rather than at once.
    cached = cached && cached.dayStartMs === dayStartMs ? { ...cached, fetchedAt: Date.now() } : null;
  } finally {
    loading = false;
    for (const listener of Array.from(listeners)) listener();
  }
}
