import {
  appleHealthAvailable,
  appleHealthHourly,
  appleHealthSleep,
  requestAppleHealthAll,
  type AppleHealthMetric,
  type AppleHealthSleep,
} from "../native/apple-health";
import { getStringSetting, setStringSetting } from "../native/settings-store";
import { healthStore } from "./health-store-files";
import { markLiveData, purgeFixtureData } from "./health-seed";
import { DAY_MS, HOUR_MS, type HealthSample, type SleepSegment, type SleepSession } from "./health-types";

/**
 * Apple Health as the Health app's source on iPhone: hourly steps, active energy, heart
 * rate, blood oxygen and HRV, and sleep sessions, read from HealthKit and stored like a
 * ring's records (so the charts, card and glance work unchanged). The first sync drops the
 * sample data. Each sync re-reads from a little before the last one, so late-arriving
 * Watch data fills in; the store skips what it already holds.
 */

const METRICS: readonly AppleHealthMetric[] = ["steps", "calories", "heartRate", "spo2", "hrv"];
/** How far back the first sync reads. */
const FIRST_SYNC_DAYS = 45;
/** Each later sync re-reads this much before the last one (Watch data lands late). */
const RESYNC_OVERLAP_MS = 2 * DAY_MS;
/** Syncs closer together than this are skipped (the app asks on every open). */
const MIN_SYNC_GAP_MS = 5 * 60_000;
/** Sleep samples further apart than this belong to separate nights. */
const SLEEP_SESSION_GAP_MS = 2 * HOUR_MS;
/** A segment's length unit in SleepSegment. */
const HALF_MINUTE_MS = 30_000;
const LAST_SYNC_KEY = "health.appleHealthSyncedAt";

/** HKCategoryValueSleepAnalysis raw values. */
const HK_IN_BED = 0;
const HK_AWAKE = 2;
const HK_DEEP = 4;
const HK_REM = 5;
/** The ring's stage ids (sleep-stages.ts STAGE_NAME_BY_ID): 0 wake, 1 REM, 2 light, 3 deep. */
const STAGE_WAKE = 0;
const STAGE_REM = 1;
const STAGE_LIGHT = 2;
const STAGE_DEEP = 3;

let lastError = "";
let syncing: Promise<boolean> | null = null;
let lastAttemptMs = 0;

/** Why the last sync failed, or "". */
export function appleHealthProblem(): string {
  return lastError;
}

export function appleHealthSyncAvailable(): boolean {
  return appleHealthAvailable();
}

/** Ask for access to everything (shows the iPhone's Health sheet the first time). */
export async function connectAppleHealth(): Promise<void> {
  await requestAppleHealthAll();
  await syncAppleHealth(true);
}

/**
 * Read new Apple Health data into the store. True when it ran and stored something.
 * force skips the minimum gap (the phone's Connect button).
 */
export function syncAppleHealth(force = false): Promise<boolean> {
  if (!appleHealthAvailable()) return Promise.resolve(false);
  if (syncing) return syncing;
  if (!force && Date.now() - lastAttemptMs < MIN_SYNC_GAP_MS) return Promise.resolve(false);
  lastAttemptMs = Date.now();
  syncing = runSync().finally(() => {
    syncing = null;
  });
  return syncing;
}

async function runSync(): Promise<boolean> {
  try {
    await requestAppleHealthAll();
    const now = Date.now();
    const last = Number(getStringSetting(LAST_SYNC_KEY, "0")) || 0;
    const sinceMs = last > 0 ? Math.max(last - RESYNC_OVERLAP_MS, now - FIRST_SYNC_DAYS * DAY_MS) : now - FIRST_SYNC_DAYS * DAY_MS;
    const samples: HealthSample[] = [];
    const problems: string[] = [];
    for (const metric of METRICS) {
      try {
        for (const hour of await appleHealthHourly(metric, sinceMs)) {
          samples.push({ metric, startMs: hour.startMs, spanMs: HOUR_MS, min: hour.min, max: hour.max, avg: hour.avg, total: hour.total });
        }
      } catch (error) {
        problems.push(`${metric}: ${String((error as Error)?.message ?? error)}`);
      }
    }
    let sessions: SleepSession[] = [];
    try {
      sessions = sleepSessions(await appleHealthSleep(sinceMs));
    } catch (error) {
      problems.push(`sleep: ${String((error as Error)?.message ?? error)}`);
    }
    lastError = problems.length === METRICS.length + 1 ? `Apple Health: ${problems[0]}` : "";
    if (!samples.length && !sessions.length) return false;
    // Real data from here on: the sample data goes, and is never seeded again.
    purgeFixtureData();
    markLiveData();
    const store = healthStore();
    const written = store.ingestSamples(samples) + store.ingestSleep(sessions);
    setStringSetting(LAST_SYNC_KEY, String(now));
    return written > 0;
  } catch (error) {
    lastError = `Apple Health: ${String((error as Error)?.message ?? error)}`;
    return false;
  }
}

function stageFor(hkValue: number): number {
  if (hkValue === HK_AWAKE) return STAGE_WAKE;
  if (hkValue === HK_REM) return STAGE_REM;
  if (hkValue === HK_DEEP) return STAGE_DEEP;
  // Core, or "asleep" from sources without stages.
  return STAGE_LIGHT;
}

function localMidnight(ms: number): number {
  const date = new Date(ms);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * Apple Health sleep samples as nights: in-bed samples are left out, samples within
 * SLEEP_SESSION_GAP_MS of each other form one session, overlaps (two sources) keep the
 * earlier sample, and gaps inside a session count as awake.
 */
export function sleepSessions(samples: readonly AppleHealthSleep[]): SleepSession[] {
  const asleep = samples
    .filter((sample) => sample.stage !== HK_IN_BED && sample.endMs > sample.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  const groups: AppleHealthSleep[][] = [];
  for (const sample of asleep) {
    const group = groups[groups.length - 1];
    const groupEnd = group ? Math.max(...group.map((entry) => entry.endMs)) : -Infinity;
    if (group && sample.startMs - groupEnd <= SLEEP_SESSION_GAP_MS) group.push(sample);
    else groups.push([sample]);
  }
  return groups.map(toSession).filter((session): session is SleepSession => session !== null);
}

function toSession(group: readonly AppleHealthSleep[]): SleepSession | null {
  const seconds = [0, 0, 0, 0];
  const segments: SleepSegment[] = [];
  const add = (stageId: number, ms: number) => {
    if (ms <= 0) return;
    seconds[stageId]! += ms / 1000;
    const halfMinutes = Math.round(ms / HALF_MINUTE_MS);
    const last = segments[segments.length - 1];
    if (last && last.stageId === stageId) segments[segments.length - 1] = { stageId, halfMinutes: last.halfMinutes + halfMinutes };
    else if (halfMinutes > 0) segments.push({ stageId, halfMinutes });
  };
  const startMs = group[0]!.startMs;
  let cursor = startMs;
  for (const sample of group) {
    if (sample.endMs <= cursor) continue;
    if (sample.startMs > cursor) add(STAGE_WAKE, sample.startMs - cursor);
    add(stageFor(sample.stage), sample.endMs - Math.max(sample.startMs, cursor));
    cursor = sample.endMs;
  }
  const [wakeSec, remSec, lightSec, deepSec] = seconds.map(Math.round) as [number, number, number, number];
  const totalSec = remSec + lightSec + deepSec;
  if (totalSec <= 0) return null;
  return { dayStartMs: localMidnight(cursor), startMs, endMs: cursor, totalSec, wakeSec, remSec, lightSec, deepSec, segments, timeResolved: true };
}
