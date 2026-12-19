/**
 * The Meta Neural Band's gesture mapping and plain-language status, shared by
 * app/g2/neural-band.ts, the glasses' Settings (app/ui/dashboard/settings-menus.ts) and the
 * phone's Neural Band page. No NativeScript imports, so the node tests can load it.
 */
import type { NeuralBandStatus } from "../native/neural-band-types";

/** The synthetic inputs a band gesture can become (a subset of WearRemoteInputKind). */
export type NeuralBandInputKind =
  | "ring-press"
  | "click"
  | "double-click"
  | "short-then-long-press"
  | "swipe-up"
  | "swipe-down"
  | "swipe-left"
  | "swipe-right"
  | "scroll-up"
  | "scroll-down";

/**
 * What one gesture becomes, or null for the pinch edges handled as a pair (`hold` starts a
 * long-press that its `release` ends; see NeuralBandRemote). The mapping follows the ring's
 * vocabulary where it can, and Meta's conventions where the band has a gesture the ring lacks:
 *
 *   any pinch, at once         -> ring-press (touch-down, for games that act on it)
 *   index tap                  -> click (select)
 *   index double tap           -> nothing (a double tap is not Back)
 *   middle tap                 -> double-click (back)
 *   middle double tap          -> home (the hub)
 *   index hold                 -> menu (the shell's menu, whose first entry is the app's own)
 *   middle hold                -> screen off (Handwriting: switch language)
 * Holds and, while the screen is off, double taps of either finger (which wake it) are
 * handled by NeuralBandRemote itself.
 *   thumb swipe                -> swipe-up/down/left/right
 *   index pinch-and-twist      -> scroll-up/down
 */
/** Band-only actions with no ring equivalent; NeuralBandRemote runs them on the shell directly. */
export type NeuralBandShellAction = "menu" | "home";

/** The middle finger's number in band gestures (the index finger is 0). */
export const NEURAL_BAND_MIDDLE_FINGER = 1;

export function neuralBandInputFor(
  gesture: string,
  finger: number | undefined,
): NeuralBandInputKind | NeuralBandShellAction | null {
  switch (gesture) {
    case "press":
      return "ring-press";
    case "tap":
      return finger === NEURAL_BAND_MIDDLE_FINGER ? "double-click" : "click";
    case "double-tap":
      return finger === NEURAL_BAND_MIDDLE_FINGER ? "home" : null;
    case "swipe-up":
    case "swipe-down":
    case "swipe-left":
    case "swipe-right":
      return gesture;
    case "dial-up":
      return "scroll-up";
    case "dial-down":
      return "scroll-down";
    default:
      return null;
  }
}

/**
 * The band's entry in the shell's battery levels: its level while connected, null otherwise
 * (so the indicator disappears with the band, as the watch's does). Charging stays null until
 * the band has said, which only its own status query does (the standard battery service doesn't).
 */
export function neuralBandBatteryLevel(status: NeuralBandStatus): { band: number | null; bandCharging: boolean | null } {
  const level = status.battery;
  if (status.state !== "connected" || !Number.isInteger(level) || level < 0 || level > 100) {
    return { band: null, bandCharging: null };
  }
  return { band: level, bandCharging: status.charging };
}

/** How long after the band last recognized a character its other gestures are ignored. */
export const HANDWRITING_GESTURE_QUIET_MS = 700;

/**
 * Whether a gesture should be dropped as a by-product of writing: while handwriting runs, a
 * finger tracing letters can also read as a tap or a swipe, and in the handwriting dialog a
 * tap sends. Releases always pass, so a hold that began before can end.
 */
export function suppressedWhileWriting(gesture: string, handwritingActive: boolean, sinceLastCharacterMs: number): boolean {
  return handwritingActive && gesture !== "release" && sinceLastCharacterMs < HANDWRITING_GESTURE_QUIET_MS;
}

/**
 * The handwriting dialog's view of the band model's state: switching on, writing, or stopped
 * (with why, when the band ended it on its own: a refused setting, silence, a dropped link).
 */
export function handwritingDialogPhase(
  phase: "idle" | "preparing" | "ready" | "restoring" | "finished",
  problem: string | undefined,
): { phase: "starting" | "ready" | "stopped"; message: string } {
  switch (phase) {
    case "preparing":
      return { phase: "starting", message: "Switching the band to handwriting…" };
    case "ready":
      return { phase: "ready", message: "" };
    default:
      if (problem?.includes(NO_MODEL_CONTROLS)) return { phase: "stopped", message: NO_HANDWRITING_FIRMWARE };
      return { phase: "stopped", message: problem ? `Handwriting stopped: ${problem}` : "Handwriting stopped." };
  }
}

/** BAND_NO_MODEL_CONTROLS (BandModelCapture.kt): the band's firmware has no handwriting controls. */
const NO_MODEL_CONTROLS = "model controls are unavailable on this band";
export const NO_HANDWRITING_FIRMWARE = "This band's firmware has no handwriting controls. A newer band firmware may add them.";

/** The band's name, or a generic one before it has said. */
export function neuralBandName(status: NeuralBandStatus): string {
  return status.name || "Neural Band";
}

/** "84%" / "84%, charging"; "" while unknown. */
export function neuralBandBatteryText(status: NeuralBandStatus): string {
  if (status.battery < 0) return "";
  return status.charging ? `${status.battery}%, charging` : `${status.battery}%`;
}

/** One line on where the band is, for the glasses' Settings and the top of the phone page. */
export function neuralBandStatusLine(status: NeuralBandStatus): string {
  if (!status.supported) return "This phone can't connect to a Meta Neural Band (it needs Android 10 or later).";
  if (!status.paired) {
    return "No band paired. Pair one from the phone app: Neural Band in the menu.";
  }
  const name = neuralBandName(status);
  switch (status.state) {
    case "connected": {
      const battery = neuralBandBatteryText(status);
      return battery ? `Connected to ${name} (${battery}).` : `Connected to ${name}.`;
    }
    case "connecting":
      return status.message ? `Connecting to ${name}: ${status.message}` : `Connecting to ${name}…`;
    case "claiming":
      return status.message ? `Setting up ${name}: ${status.message}` : `Setting up ${name}…`;
    case "error":
      return status.message ? `${name}: ${status.message}` : `${name} couldn't connect.`;
    default:
      return `${name} is paired but not connected.`;
  }
}

/** Two dots written this close together are the double dot (start writing, or the send options). */
export const DOUBLE_DOT_GAP_MS = 700;
/** A dot this close after a gesture was the pinch itself, read by the handwriting model as a dot. */
export const DOT_AFTER_GESTURE_MS = 500;

/**
 * Spots the double dot: two "." symbols from the band's handwriting model in quick
 * succession, with no pinch or swipe between or just before. Pure, for the tests.
 */
export class DoubleDotDetector {
  private lastDotAtMs = Number.NEGATIVE_INFINITY;
  private lastGestureAtMs = Number.NEGATIVE_INFINITY;

  /** Any band gesture: it breaks a pair, and a dot right after it is ignored. */
  gesture(nowMs: number): void {
    this.lastGestureAtMs = nowMs;
    this.lastDotAtMs = Number.NEGATIVE_INFINITY;
  }

  /** One written symbol; true when it completes a double dot. */
  symbol(symbol: string, nowMs: number): boolean {
    if (symbol !== "." || nowMs - this.lastGestureAtMs < DOT_AFTER_GESTURE_MS) {
      this.lastDotAtMs = Number.NEGATIVE_INFINITY;
      return false;
    }
    if (nowMs - this.lastDotAtMs <= DOUBLE_DOT_GAP_MS) {
      this.lastDotAtMs = Number.NEGATIVE_INFINITY;
      return true;
    }
    this.lastDotAtMs = nowMs;
    return false;
  }
}
