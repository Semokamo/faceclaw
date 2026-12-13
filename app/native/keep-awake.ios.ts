import { Application } from "@nativescript/core";

declare const FaceclawKeepAwake: any;

/**
 * Keep the app running in the background (FaceclawKeepAwake: coarse location updates that
 * never pause). With While Using location permission iOS only lets it start while the app
 * is in front, so a start that was refused is tried again on the next return to the app.
 */
let wanted = false;
let running = false;
let listening = false;

export function setKeepAwake(on: boolean): void {
  wanted = on;
  if (!on) {
    if (running) FaceclawKeepAwake.shared().stop();
    running = false;
    return;
  }
  if (!listening) {
    listening = true;
    Application.on(Application.resumeEvent, () => { if (wanted && !running) tryStart(); });
  }
  if (!running) tryStart();
}

function tryStart(): void {
  try {
    running = Boolean(FaceclawKeepAwake.shared().start());
  } catch {
    running = false;
  }
}
