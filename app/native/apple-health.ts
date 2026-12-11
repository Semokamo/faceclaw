/** Apple Health steps; iPhone only (apple-health.ios.ts). */
export type HourlySteps = Array<{ startMs: number; steps: number }>;

export function appleHealthAvailable(): boolean {
  return false;
}

export function requestAppleHealthSteps(): Promise<void> {
  return Promise.reject(new Error("Apple Health is only on iPhone."));
}

export function appleHealthHourlySteps(_sinceMs: number): Promise<HourlySteps> {
  return Promise.reject(new Error("Apple Health is only on iPhone."));
}

/** The metrics read by the hour (FaceclawHealth.swift's hourlyTypes). */
export type AppleHealthMetric = "steps" | "calories" | "heartRate" | "spo2" | "hrv";
export type AppleHealthHour = { startMs: number; min: number; max: number; avg: number; total: number };
/** A sleep sample; stage is HKCategoryValueSleepAnalysis (0 in bed, 1 asleep, 2 awake, 3 core, 4 deep, 5 REM). */
export type AppleHealthSleep = { startMs: number; endMs: number; stage: number };

export function requestAppleHealthAll(): Promise<void> {
  return Promise.reject(new Error("Apple Health is only on iPhone."));
}

export function appleHealthHourly(_metric: AppleHealthMetric, _sinceMs: number): Promise<AppleHealthHour[]> {
  return Promise.reject(new Error("Apple Health is only on iPhone."));
}

export function appleHealthSleep(_sinceMs: number): Promise<AppleHealthSleep[]> {
  return Promise.reject(new Error("Apple Health is only on iPhone."));
}
