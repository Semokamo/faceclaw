import { nextBucketStart } from "./health-derive";
import { isFixtureData } from "./health-seed";
import { healthStore } from "./health-store-files";
import { onAppleStepsChanged, withAppleSteps } from "./apple-steps";
import { startOfLocalDay } from "./health-types";

/** The count is reread from the store at most this often (the hub paints far more often). */
const REREAD_MS = 60_000;

let cached: { at: number; steps: number | null } | null = null;

/** Today's steps (Apple Health's where the phone has them, else the ring's), or null with none. */
export function todaySteps(nowMs = Date.now()): number | null {
  if (cached && nowMs - cached.at < REREAD_MS) return cached.steps;
  let steps: number | null = null;
  try {
    if (!isFixtureData()) {
      const today = startOfLocalDay(nowMs);
      const samples = withAppleSteps(healthStore().samplesInRange(today, nextBucketStart(today, "day")), today)
        .filter((sample) => sample.metric === "steps");
      steps = samples.length ? Math.round(samples.reduce((sum, sample) => sum + (sample.total ?? 0), 0)) : null;
    }
  } catch (error) {
    console.warn("today's steps failed", error);
  }
  cached = { at: nowMs, steps };
  return steps;
}

/** Called when Apple Health's count lands; the next read sees it. */
export function onTodayStepsChanged(listener: () => void): () => void {
  return onAppleStepsChanged(() => {
    cached = null;
    listener();
  });
}
