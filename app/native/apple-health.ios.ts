import { type AppleHealthHour, type AppleHealthMetric, type AppleHealthSleep, type HourlySteps } from "./apple-health";

export type { AppleHealthHour, AppleHealthMetric, AppleHealthSleep, HourlySteps } from "./apple-health";

declare const FaceclawHealth: any;

let health: any = null;

function native(): any {
  health ??= FaceclawHealth.new();
  return health;
}

/** Whether this iPhone has Apple Health (FaceclawHealth.swift). */
export function appleHealthAvailable(): boolean {
  try {
    return typeof FaceclawHealth !== "undefined" && Boolean(FaceclawHealth.isAvailable());
  } catch {
    return false;
  }
}

/** Ask to read steps (once; iOS remembers). Rejects with why it couldn't ask. */
export function requestAppleHealthSteps(): Promise<void> {
  if (!appleHealthAvailable()) return Promise.reject(new Error("Apple Health is not available."));
  return new Promise((resolve, reject) => {
    native().requestStepsWithCompletion((error: string | null) => (error ? reject(new Error(String(error))) : resolve()));
  });
}

/** Hourly step totals since `sinceMs`. */
export function appleHealthHourlySteps(sinceMs: number): Promise<HourlySteps> {
  if (!appleHealthAvailable()) return Promise.reject(new Error("Apple Health is not available."));
  return new Promise((resolve, reject) => {
    native().hourlyStepsSinceCompletion(sinceMs, (json: string | null, error: string | null) => {
      if (error) {
        reject(new Error(String(error)));
        return;
      }
      try {
        const rows = JSON.parse(String(json ?? "[]")) as Array<[number, number]>;
        resolve(rows.map(([startMs, steps]) => ({ startMs: Number(startMs), steps: Number(steps) })));
      } catch (parseError) {
        reject(parseError as Error);
      }
    });
  });
}

/** Ask to read every metric and sleep (once; iOS remembers). Rejects with why it couldn't ask. */
export function requestAppleHealthAll(): Promise<void> {
  if (!appleHealthAvailable()) return Promise.reject(new Error("Apple Health is not available."));
  return new Promise((resolve, reject) => {
    native().requestAllWithCompletion((error: string | null) => (error ? reject(new Error(String(error))) : resolve()));
  });
}

function rowsFrom<T>(json: string | null, error: string | null, map: (row: number[]) => T): T[] {
  if (error) throw new Error(String(error));
  const rows = JSON.parse(String(json ?? "[]")) as number[][];
  return rows.map((row) => map(row.map(Number)));
}

/** One metric by the hour since `sinceMs`. */
export function appleHealthHourly(metric: AppleHealthMetric, sinceMs: number): Promise<AppleHealthHour[]> {
  if (!appleHealthAvailable()) return Promise.reject(new Error("Apple Health is not available."));
  return new Promise((resolve, reject) => {
    native().hourlySinceCompletion(metric, sinceMs, (json: string | null, error: string | null) => {
      try {
        resolve(rowsFrom(json, error, ([startMs, min, max, avg, total]) => ({ startMs: startMs!, min: min!, max: max!, avg: avg!, total: total! })));
      } catch (failure) {
        reject(failure as Error);
      }
    });
  });
}

/** Sleep samples since `sinceMs`, oldest first. */
export function appleHealthSleep(sinceMs: number): Promise<AppleHealthSleep[]> {
  if (!appleHealthAvailable()) return Promise.reject(new Error("Apple Health is not available."));
  return new Promise((resolve, reject) => {
    native().sleepSamplesSinceCompletion(sinceMs, (json: string | null, error: string | null) => {
      try {
        resolve(rowsFrom(json, error, ([startMs, endMs, stage]) => ({ startMs: startMs!, endMs: endMs!, stage: stage! })));
      } catch (failure) {
        reject(failure as Error);
      }
    });
  });
}
