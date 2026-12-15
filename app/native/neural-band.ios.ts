/**
 * iOS twin of neural-band.ts: the Meta Neural Band over FaceclawNeuralBand
 * (App_Resources/iOS/src/FaceclawNeuralBand.m), which runs the Bluetooth link with the
 * protocol core in Rust (native/band). Its raw events (documented in FaceclawNeuralBand.h)
 * are turned here into the same NeuralBandEvents the Android bridge sends, so
 * app/g2/neural-band.ts treats both alike.
 *
 * Differences from Android, for now:
 * - Claiming runs natively (FaceclawMetaAuth.m signs in and asks Meta's ownership service,
 *   band-ffi runs the ceremony); a key from air-gestures on a computer can still be imported
 *   (importFromClipboard).
 * - Gestures come from band-core's recognizer (taps, double taps, holds, swipes): there are no
 *   separate pinch edges or dial, so a hold is reported as a press, hold and release at once.
 * - Handwriting is the band's own recognizer; the text is composed here from its symbols.
 */
import {
  UNSUPPORTED_STATUS,
  type BandPointerEvent,
  type NeuralBandEvent,
  type NeuralBandGesture,
  type NeuralBandHandwritingPhase,
  type NeuralBandState,
  type NeuralBandStatus,
} from "./neural-band-types";
import { isLetter } from "../util/unicode-class";

export { type BandPointerEvent, type NeuralBandEvent, type NeuralBandGesture, type NeuralBandStatus };

declare const FaceclawNeuralBand: any;
declare const UIPasteboard: any;

type Listener = (event: NeuralBandEvent) => void;

/** FaceclawNeuralBand.h's phases. */
type NativePhase = "nokey" | "off" | "idle" | "searching" | "connecting" | "pairing" | "opening" | "starting" | "claiming" | "live" | "failed";

const FINGER_INDEX = 0;
const FINGER_MIDDLE = 1;

/**
 * Special entries in the band's handwriting model list. Keep in sync with
 * native/band/band-core/src/handwriting.rs (`symbol`).
 */
const HandwritingIndex = {
  /** The model's "0": inside a word it is nearly always an "o". */
  DIGIT_ZERO: 52,
  PAUSE: 87,
  SPACE_ALT: 88,
  BACKSPACE: 94,
  ENTER: 95,
  SPACE: 96,
  SHIFT: 97,
  PINCH: 98,
  BLANK: 99,
} as const;

const IGNORED_SYMBOLS: ReadonlySet<number> = new Set([
  HandwritingIndex.PAUSE,
  HandwritingIndex.SHIFT,
  HandwritingIndex.PINCH,
  HandwritingIndex.BLANK,
]);

/** Apply one handwritten symbol to the text so far. */
/** The band reports odds for the letters a-z. */
const LETTER_COUNT = 26;

export function applyHandwrittenSymbol(text: string, index: number, symbol: string): string {
  if (index === HandwritingIndex.BACKSPACE) return Array.from(text).slice(0, -1).join("");
  if (index === HandwritingIndex.ENTER) return `${text}\n`;
  if (index === HandwritingIndex.SPACE || index === HandwritingIndex.SPACE_ALT) {
    return text === "" || /\s$/.test(text) ? text : `${text} `;
  }
  if (IGNORED_SYMBOLS.has(index) || !symbol) return text;
  const letter = index === HandwritingIndex.DIGIT_ZERO && isLetter(Array.from(text).pop() ?? "") ? "o" : symbol;
  return text + letter.toLowerCase();
}

/** band-core's gesture names ("index tap", "middle double tap", "swipe up") as NeuralBandEvents. */
const MS_PER_SECOND = 1000;
/** A pause longer than this (seconds) starts the turn afresh. */
const DIAL_IDLE_S = 0.35;
/** Degrees of the band's relative estimate per step (two, as on Android: 0.5 a degree). */
const DIAL_STEPS_PER_DEGREE = 0.5;
/** At most one step this often (seconds), so a fast flick doesn't race through a list. */
const DIAL_MIN_INTERVAL_S = 0.08;
/** Excess turn kept between steps (a fast flick's extra steps are dropped). */
const DIAL_MAX_REMAINDER = 2;

/**
 * Dial turns (degrees) into scroll steps, as Android's DialRouter does
 * (native/kotlin/shared/.../Gestures.kt; keep them in step).
 */
export class DialSteps {
  private remainder = 0;
  private lastStep = Number.NEGATIVE_INFINITY;
  private lastInput = Number.NEGATIVE_INFINITY;

  reset(): void {
    this.remainder = 0;
    this.lastStep = Number.NEGATIVE_INFINITY;
    this.lastInput = Number.NEGATIVE_INFINITY;
  }

  /** -1, 0 or 1 steps for a turn of `degrees` at `now` (seconds). */
  turn(degrees: number, now: number): number {
    if (!Number.isFinite(degrees) || !Number.isFinite(now)) return 0;
    if (now - this.lastInput > DIAL_IDLE_S) this.reset();
    this.lastInput = now;
    if (this.remainder * degrees < 0) this.remainder = 0;
    this.remainder = Math.min(DIAL_MAX_REMAINDER, Math.max(-DIAL_MAX_REMAINDER, this.remainder + degrees * DIAL_STEPS_PER_DEGREE));
    if (now - this.lastStep < DIAL_MIN_INTERVAL_S) return 0;
    const steps = Math.max(-1, Math.min(1, Math.trunc(this.remainder)));
    if (!steps) return 0;
    this.remainder %= 1;
    this.lastStep = now;
    return steps;
  }
}

function gestureEvents(name: string): NeuralBandEvent[] {
  const swipe = /^swipe (up|down|left|right)$/.exec(name);
  if (swipe) return [{ type: "gesture", gesture: `swipe-${swipe[1]}` as NeuralBandGesture }];
  const tap = /^(index|middle) (tap|double tap|hold)$/.exec(name);
  if (!tap) return [];
  const finger = tap[1] === "middle" ? FINGER_MIDDLE : FINGER_INDEX;
  switch (tap[2]) {
    case "tap":
      return [{ type: "gesture", gesture: "tap", finger }];
    case "double tap":
      return [{ type: "gesture", gesture: "double-tap", finger }];
    default:
      return (["press", "hold", "release"] as const).map(gesture => ({ type: "gesture" as const, gesture, finger }));
  }
}

function stateFor(phase: NativePhase): NeuralBandState {
  switch (phase) {
    case "live": return "connected";
    case "searching":
    case "connecting":
    case "pairing":
    case "opening":
    case "starting": return "connecting";
    case "claiming": return "claiming";
    case "failed": return "error";
    case "nokey": return "idle";
    default: return "disconnected";
  }
}

function messageFor(phase: NativePhase, message: string | null): string {
  switch (phase) {
    case "off": return "Bluetooth is off.";
    case "searching": return "looking for the band";
    case "pairing": return "pairing (accept the prompt)";
    case "opening":
    case "starting": return "starting";
    case "claiming": return `claiming: ${message ?? "connecting"}`;
    default: return message ?? "";
  }
}

class NeuralBandBridge {
  private nativeBand: any = undefined;
  private readonly listeners = new Set<Listener>();
  private phase: NativePhase = "nokey";
  private message: string | null = null;
  private battery = -1;
  private charging: boolean | null = null;
  private writing = false;
  private scanning = false;
  private text = "";

  private native(): any {
    if (this.nativeBand !== undefined) return this.nativeBand;
    try {
      const band = FaceclawNeuralBand.shared();
      band.eventHandler = (json: string) => this.handleNative(String(json));
      this.nativeBand = band;
      band.publish();
    } catch (error) {
      console.warn("neural band bridge unavailable", error);
      this.nativeBand = null;
    }
    return this.nativeBand;
  }

  isSupported(): boolean {
    return this.native() !== null;
  }

  onEvent(listener: Listener): () => void {
    this.listeners.add(listener);
    this.native();
    listener({ type: "status", ...this.getStatus() });
    return () => {
      this.listeners.delete(listener);
    };
  }

  getStatus(): NeuralBandStatus {
    const native = this.native();
    if (!native) return UNSUPPORTED_STATUS;
    const hasBand = Boolean(native.hasBand());
    const handwritingPhase: NeuralBandHandwritingPhase = this.writing ? "ready" : "idle";
    return {
      ...UNSUPPORTED_STATUS,
      supported: true,
      state: stateFor(this.phase),
      message: messageFor(this.phase, this.message),
      paired: hasBand,
      claimed: hasBand,
      metaSignedIn: Boolean(native.metaSignedIn()),
      scanning: this.scanning,
      name: hasBand ? String(native.bandName() ?? "") : "",
      battery: this.battery,
      charging: this.charging,
      handwritingModel: true,
      handwritingPhase,
    };
  }

  /** Import the band file copied to the clipboard (air-gestures-band.json), then clear it. iOS only. */
  importFromClipboard(): string | null {
    const native = this.native();
    if (!native) return "This build has no Neural Band support.";
    const pasteboard = UIPasteboard.generalPasteboard;
    const json = pasteboard.string ? String(pasteboard.string) : "";
    if (!json.trim()) return "Copy the text of air-gestures-band.json first.";
    const error = native.importBandFile(json);
    if (error) return String(error);
    // The owner key controls the band: don't leave it on the clipboard.
    pasteboard.string = "";
    this.emitStatus();
    return null;
  }

  startMetaSignIn(): boolean {
    return Boolean(this.native()?.startMetaSignIn());
  }

  signOutMeta(): void {
    this.native()?.signOutMeta();
  }

  startScan(): void {
    this.native()?.startScan();
  }

  stopScan(): void {
    this.native()?.stopScan();
  }

  /** Claim the band (in pairing mode) for this phone; one this phone already owns just connects. */
  pair(address: string, _name: string): void {
    const native = this.native();
    if (!native) return;
    if (native.hasBand() && !native.metaSignedIn()) {
      native.connect();
      return;
    }
    native.claim(address);
  }

  connect(): void { this.native()?.connect(); }
  disconnect(): void { this.native()?.disconnect(); }

  forget(): void {
    this.native()?.forgetBand();
    this.emitStatus();
  }

  /** Pinch-and-twist (FaceclawNeuralBand -setTwist:): kept, and sent again on every new link. */
  setTwistScroll(enabled: boolean): void {
    this.twist = enabled;
    this.dial.reset();
    if (this.phase === "live") this.native()?.setTwist(enabled);
  }

  private twist = false;
  private readonly dial = new DialSteps();

  /** With the twist on: whether an index hold waits for its release (FaceclawNeuralBand -setHoldWaits:). */
  setHoldWaits(on: boolean): void {
    this.holdWaits = on;
    if (this.phase === "live") this.native()?.setHoldWaits(on);
  }

  private holdWaits = true;
  setGestureHaptics(_enabled: boolean): void {}

  /**
   * The band's own standby (FaceclawNeuralBand -setStandby:): no gestures, less battery.
   * Only sent while connected and when it changes; a new connection asks for active itself.
   */
  setStandby(on: boolean): void {
    if (this.phase !== "live" || on === this.standby) return;
    this.standby = on;
    this.native()?.setStandby(on);
  }

  private standby = false;
  private readonly wakeListeners = new Set<() => void>();

  /** Called when the band wakes itself from standby. Returns the unsubscribe. */
  onWokeFromStandby(listener: () => void): () => void {
    this.wakeListeners.add(listener);
    return () => this.wakeListeners.delete(listener);
  }

  setHandwriting(enabled: boolean): void {
    if (enabled && this.phase !== "live") throw new Error("Connect the Neural Band first.");
    if (enabled) this.text = "";
    this.native()?.setWriting(enabled);
  }

  setHandwritingText(text: string): void {
    this.text = text;
  }

  private readonly pointerListeners = new Set<(event: BandPointerEvent) => void>();

  /**
   * Pointer mode (the Canvas app): while a listener is subscribed, the band streams motion
   * and reports hand rotation and pen up/down (a held index pinch). Returns the unsubscribe;
   * the last one turns it off. A band that isn't connected yet (or reconnects) gets pointer
   * mode once its link is up.
   */
  startPointer(listener: (event: BandPointerEvent) => void): (() => void) | null {
    this.pointerListeners.add(listener);
    if (this.pointerListeners.size === 1 && this.phase === "live") this.native()?.setPointer(true);
    return () => {
      if (!this.pointerListeners.delete(listener) || this.pointerListeners.size) return;
      if (this.phase === "live") this.native()?.setPointer(false);
    };
  }

  /** Pointer mode: the hand's position now is the start again (its twist, see the band side). */
  restartPointer(): void {
    if (this.pointerListeners.size && this.phase === "live") this.native()?.setPointer(true);
  }

  private emitPointer(event: BandPointerEvent): void {
    for (const listener of Array.from(this.pointerListeners)) listener(event);
  }

  setHand(_hand: "left" | "right"): void {
    throw new Error("Setting the wrist isn't supported on iPhone yet.");
  }

  private handleNative(json: string): void {
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(json);
    } catch {
      return;
    }
    switch (event.t) {
      case "state": {
        const wasLive = this.phase === "live";
        this.phase = String(event.phase) as NativePhase;
        // A new link starts without motion: the dial goes back on.
        if (this.phase === "live" && !wasLive && this.twist) this.native()?.setTwist(true);
        if (this.phase === "live" && !wasLive && !this.holdWaits) this.native()?.setHoldWaits(false);
        // ...and without pointer mode: Canvas, if open, gets it back.
        if (this.phase === "live" && !wasLive && this.pointerListeners.size) this.native()?.setPointer(true);
        // A new link asks the band for active by itself.
        if (this.phase !== "live") this.standby = false;
        this.message = typeof event.message === "string" ? event.message : null;
        this.emitStatus();
        return;
      }
      case "dial": {
        const steps = this.dial.turn(Number(event.d), Date.now() / MS_PER_SECOND);
        if (steps) this.emit({ type: "gesture", gesture: steps > 0 ? "dial-up" : "dial-down" });
        return;
      }
      case "twist":
        return;
      case "discovered":
        this.emit({ type: "discovered", name: String(event.name ?? ""), address: String(event.address ?? ""), rssi: Number(event.rssi) || 0 });
        return;
      case "scanning":
        this.scanning = event.on === true;
        this.emitStatus();
        return;
      case "meta":
        this.emitStatus();
        return;
      case "battery":
        this.battery = typeof event.level === "number" ? event.level : -1;
        this.charging = typeof event.charging === "boolean" ? event.charging : null;
        this.emitStatus();
        return;
      case "writing": {
        const on = event.on === true;
        if (on === this.writing) return;
        this.writing = on;
        this.emit({ type: "handwriting-state", phase: on ? "ready" : "finished", message: "", verified: true });
        this.emitStatus();
        return;
      }
      case "band-woke":
        // The band left its standby on its own (a middle double tap): stream data came back.
        this.standby = false;
        this.log(`woke from standby after ${Math.round(Number(event.quiet) || 0)} s quiet`);
        for (const listener of Array.from(this.wakeListeners)) listener();
        return;
      case "log":
        // The band's own power settings, read once a link (read only).
        if (typeof event.message === "string") this.log(event.message);
        return;
      case "standby":
        this.log(event.on === true ? "standby asked (gestures off, wake gesture only)" : "active asked");
        return;
      case "power":
        this.log(powerLine(event));
        return;
      case "move":
        if (Array.isArray(event.d)) {
          const [x, y, z] = (event.d as unknown[]).map(Number);
          this.emitPointer({ type: "move", degrees: [x || 0, y || 0, z || 0] });
        }
        return;
      case "pen":
        this.emitPointer({ type: "pen", down: event.down === true });
        return;
      case "pointer":
        return;
      case "gesture":
        if (typeof event.name === "string") for (const gesture of gestureEvents(event.name)) this.emit(gesture);
        return;
      case "written":
        if (!this.writing || typeof event.index !== "number") return;
        const symbol = typeof event.symbol === "string" ? event.symbol : "";
        const letters = Array.isArray(event.letters) && event.letters.length === LETTER_COUNT
          ? event.letters.map((odd) => (typeof odd === "number" ? odd : 0)) : null;
        this.text = applyHandwrittenSymbol(this.text, event.index, symbol);
        this.emit({ type: "handwriting", text: this.text, symbol: { index: event.index, symbol, letters } });
        return;
      default:
        return;
    }
  }

  private emitStatus(): void {
    this.emit({ type: "status", ...this.getStatus() });
  }

  private log(text: string): void {
    this.emit({ type: "log", text: `Neural Band: ${text}` });
  }

  private emit(event: NeuralBandEvent): void {
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(event);
      } catch (error) {
        console.warn("neural band listener failed", error);
      }
    }
  }
}

export const neuralBand = new NeuralBandBridge();

/** One line of the band link's power report (native `power` event, every minute). */
export function powerLine(event: Record<string, unknown>): string {
  const rate = (name: string): string => {
    const value = event[name] as { frames?: unknown; bytes?: unknown } | undefined;
    const frames = typeof value?.frames === "number" ? value.frames : 0;
    const bytes = typeof value?.bytes === "number" ? value.bytes : 0;
    return frames > 0 ? ` ${name} ${frames}/s (${bytes} B/s)` : "";
  };
  const streams = ["gesture", "gyro", "orientation", "inference", "emg", "replies", "other"].map(rate).join("");
  const state = [
    event.standby === true ? "standby" : "active",
    event.motion === true ? "motion on" : "gestures only",
    event.writing === true ? "handwriting" : "",
  ].filter(Boolean).join(", ");
  const battery = typeof event.battery === "number" ? ` battery ${event.battery}%` : "";
  const drain = typeof event.drainPerHour === "number" ? `, ${event.drainPerHour}%/h` : "";
  return `power ${event.seconds} s: in ${event.inPerSecond} B/s, out ${event.outPerSecond} B/s;${streams || " nothing"}; ${state};${battery}${drain}`;
}
