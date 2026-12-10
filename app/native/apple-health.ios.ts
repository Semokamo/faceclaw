import { type HourlySteps } from "./apple-health";

export type { HourlySteps } from "./apple-health";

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
