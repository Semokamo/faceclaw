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
