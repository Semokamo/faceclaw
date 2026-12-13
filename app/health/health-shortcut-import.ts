import { HOUR_MS, type HealthSample, type SampleMetric, type SleepSession } from "./health-types";

/**
 * Health data handed over by an iOS Shortcut instead of HealthKit (a sideloaded build can
 * lose the HealthKit permission when it is re-signed). The shortcut saves a text file into
 * Faceclaw's folder in the Files app, one sample per line:
 *
 *   type,start,end,value
 *   steps,2026-12-13T08:00:00+01:00,2026-12-13T08:10:00+01:00,523
 *   sleep,2026-12-13T00:10:00+01:00,2026-12-13T01:40:00+01:00,Core
 *
 * Types are Health's own names or short ones (steps, active energy, heart rate, blood
 * oxygen, heart rate variability, sleep); values may carry units ("72 count/min", "98 %").
 * Sleep's value is its stage (Core, Deep, REM, Awake, In Bed, Asleep). Pure: no
 * NativeScript, so the node tests load it.
 */

/** HKCategoryValueSleepAnalysis numbers, as apple-health-sync.ts's sleepSessions takes them. */
const SLEEP_STAGES: Record<string, number> = { "in bed": 0, inbed: 0, asleep: 1, unspecified: 1, awake: 2, core: 3, light: 3, deep: 4, rem: 5 };
const METRIC_NAMES: Array<[RegExp, SampleMetric]> = [
  [/^(steps?|step count)$/, "steps"],
  [/^(active energy|active energy burned|calories|energy)$/, "calories"],
  [/^(heart rate variability|hrv)$/, "hrv"],
  [/^(heart rate|hr|pulse)$/, "heartRate"],
  [/^(blood oxygen|oxygen saturation|spo2)$/, "spo2"],
];
/** Blood oxygen as a fraction (0.97) is turned into a percentage. */
const FRACTION_LIMIT = 1;
const PERCENT = 100;

export type ShortcutSleepRecord = { startMs: number; endMs: number; stage: number };
export type ShortcutImport = { samples: HealthSample[]; sleep: ShortcutSleepRecord[]; skipped: number };

function metricFor(name: string): SampleMetric | "sleep" | null {
  const key = name.trim().toLowerCase().replace(/_/g, " ");
  if (key === "sleep" || key === "sleep analysis") return "sleep";
  for (const [pattern, metric] of METRIC_NAMES) if (pattern.test(key)) return metric;
  return null;
}

function localHourStart(ms: number): number {
  const date = new Date(ms);
  date.setMinutes(0, 0, 0);
  return date.getTime();
}

/** Split a CSV line on commas outside quotes. */
function fields(line: string): string[] {
  const out: string[] = [];
  let current = "";
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) { out.push(current.trim()); current = ""; }
    else current += ch;
  }
  out.push(current.trim());
  return out;
}

/** Parse the shortcut's file into hourly samples (as HealthKit's sync stores them) and sleep records. */
export function parseShortcutHealth(text: string): ShortcutImport {
  const hours = new Map<string, { metric: SampleMetric; startMs: number; values: number[] }>();
  const sleep: ShortcutSleepRecord[] = [];
  let skipped = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.toLowerCase().startsWith("type,")) continue;
    const [type = "", start = "", end = "", value = ""] = fields(line);
    const metric = metricFor(type);
    const startMs = Date.parse(start);
    const endMs = end ? Date.parse(end) : startMs;
    if (!metric || !Number.isFinite(startMs)) {
      skipped++;
      continue;
    }
    if (metric === "sleep") {
      const stage = SLEEP_STAGES[value.trim().toLowerCase()];
      if (stage === undefined || !Number.isFinite(endMs) || endMs <= startMs) { skipped++; continue; }
      sleep.push({ startMs, endMs, stage });
      continue;
    }
    let number = Number.parseFloat(value.replace(/[^0-9.-]/g, " ").trim().split(/\s+/)[0] ?? "");
    if (!Number.isFinite(number)) { skipped++; continue; }
    if (metric === "spo2" && number <= FRACTION_LIMIT) number *= PERCENT;
    const hour = localHourStart(startMs);
    const key = `${metric}:${hour}`;
    const bucket = hours.get(key) ?? { metric, startMs: hour, values: [] };
    bucket.values.push(number);
    hours.set(key, bucket);
  }
  const samples: HealthSample[] = Array.from(hours.values(), ({ metric, startMs, values }) => {
    const total = values.reduce((sum, value) => sum + value, 0);
    const cumulative = metric === "steps" || metric === "calories";
    return cumulative
      ? { metric, startMs, spanMs: HOUR_MS, min: total, max: total, avg: total, total }
      : { metric, startMs, spanMs: HOUR_MS, min: Math.min(...values), max: Math.max(...values), avg: total / values.length, total };
  });
  return { samples, sleep, skipped };
}

/** Store what a shortcut file holds; the count of samples and nights stored. */
export function storeShortcutHealth(
  parsed: ShortcutImport,
  toSessions: (records: ShortcutSleepRecord[]) => SleepSession[],
  store: { ingestSamples(samples: readonly HealthSample[]): number; ingestSleep(sessions: readonly SleepSession[]): number },
): number {
  return store.ingestSamples(parsed.samples) + store.ingestSleep(toSessions(parsed.sleep));
}
