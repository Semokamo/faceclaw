/**
 * The Meta Neural Band as an input device for the glasses. The band connects to the phone
 * directly (app/native/neural-band.ts over FaceclawNeuralBand.kt); its gestures go through the
 * same synthetic-input path as the watch remote, tagged as watch input, so the shell's spatial
 * (four-way) scheme applies: thumb swipes move in four directions instead of being folded into
 * a one-dimensional scroll.
 *
 * The mapping itself (neuralBandInputFor) is in neural-band-core.ts. A held pinch on either
 * index finger is a long-press that lasts until the pinch lets go; a held middle pinch opens
 * the system menu. A held index
 * pinch that turned into the dial is not a hold (the native side never reports it).
 *
 * It is also the shell's handwriting source (Shell.startHandwritingInput): the band's own
 * handwriting model, switched on only while the Handwriting dialog is open.
 */
import { noteBandGesture } from "../ui/band-gesture";
import { neuralBand, type NeuralBandEvent, type NeuralBandStatus } from "../native/neural-band";
import {
  neuralBandEnabledSetting,
  neuralBandHapticsSetting,
  neuralBandTwistScrollSetting,
  onAnySettingChanged,
} from "../ui/dashboard-settings";
import { type HandwritingListener, type HandwritingSource } from "../ui/shell/handwriting-input";
import { shell } from "../ui/shell/shell";
import { formatErrorMessage } from "../util/format-error";
import { handwritingDialogPhase, NEURAL_BAND_MIDDLE_FINGER, neuralBandBatteryLevel, neuralBandInputFor, suppressedWhileWriting } from "./neural-band-core";
import type { WearRemoteInputKind } from "./wear-remote";
import { bandTwistHandler, bandTwistWanted, onBandTwistDemandChanged } from "../native/band-twist-demand";

export type NeuralBandRemoteHost = {
  injectInput: (kind: WearRemoteInputKind) => Promise<void>;
  /** Gestures have a display to act on: the glasses, or the phone's preview without them. */
  takesInput: () => boolean;
  appendLog: (line: string) => void;
  /** The band's level in shell.getBatteryLevels() changed: repaint the indicators that show it. */
  batteryChanged: () => void;
};

/** Twist (the band's motion stream) stays on this long after nothing wants it any more. */
const TWIST_OFF_DELAY_MS = 30_000;
/** Screen off: two middle taps this close together count as the wake double tap. */
const WAKE_TAP_GAP_MS = 700;

/** How long a single tap waits for a double tap before it counts (the band sends both). */
const TAP_WAIT_MS = 400;

export class NeuralBandRemote implements HandwritingSource {
  readonly name = "Neural Band";
  /** The open Handwriting dialog, while the band's handwriting model is ours. */
  private handwritingListener: HandwritingListener | null = null;
  private lastCharacterAtMs = 0;
  /** Fingers whose pinch became a hold, so their release ends a long-press. */
  private readonly holding = new Set<number>();
  /** Gestures are delivered in order: a press must reach the shell before the click it began. */
  private queue: Promise<void> = Promise.resolve();
  /** A single tap waiting to see whether a double tap follows (see TAP_WAIT_MS). */
  private pendingTap: { finger: number | undefined; timer: ReturnType<typeof setTimeout> } | null = null;
  private status: NeuralBandStatus = neuralBand.getStatus();
  private lastEnabled: boolean | null = null;
  private lastTwistScroll: boolean | null = null;
  private twistOffTimer: ReturnType<typeof setTimeout> | null = null;
  /** Screen off: when a lone middle tap came (0: none waiting for its pair). */
  private lastMiddleTapAtMs = 0;
  private lastHaptics: boolean | null = null;

  constructor(private readonly host: NeuralBandRemoteHost) {
    if (!neuralBand.isSupported()) return;
    neuralBand.onEvent((event) => this.handleEvent(event));
    onAnySettingChanged(() => this.applySettings());
    onBandTwistDemandChanged(() => this.applySettings());
    this.applySettings();
  }

  getStatus(): NeuralBandStatus {
    return this.status;
  }

  /**
   * The handwriting source for the shell: the band, while it is connected and in use, unless
   * its firmware is known to have no handwriting (the phone's Neural Band page says so).
   */
  handwritingSource(): HandwritingSource | null {
    return this.status.state === "connected" && neuralBandEnabledSetting.get() && !this.status.handwritingUnsupported
      ? this : null;
  }

  start(listener: HandwritingListener): string | null {
    if (this.status.state !== "connected") return "Connect the Neural Band first.";
    try {
      neuralBand.setHandwriting(true);
    } catch (error) {
      return formatErrorMessage(error);
    }
    this.handwritingListener = listener;
    this.lastCharacterAtMs = 0;
    this.host.appendLog("Neural Band: handwriting on");
    return null;
  }

  setText(text: string): void {
    if (this.handwritingListener) neuralBand.setHandwritingText(text);
  }

  stop(): void {
    if (!this.handwritingListener) return;
    this.handwritingListener = null;
    this.host.appendLog("Neural Band: handwriting off");
    try {
      neuralBand.setHandwriting(false);
    } catch {
      // Disconnected meanwhile: the next connection puts the band's model back.
    }
  }

  /** Push changed settings to the band, and connect or disconnect it to match "enabled". */
  private applySettings(): void {
    // Pinch-and-twist only where something takes it (the hub's volume or brightness, an app in
    // front) or with "Pinch and twist to scroll"; otherwise the band's motion stream stays off.
    // On at once; off only after a while without demand, so moving between the hub and apps
    // (or the screen going off and on) doesn't switch the band's motion stream back and forth.
    const twist = neuralBandTwistScrollSetting.get() || bandTwistWanted();
    if (twist) {
      if (this.twistOffTimer !== null) clearTimeout(this.twistOffTimer);
      this.twistOffTimer = null;
      if (this.lastTwistScroll !== true) {
        this.lastTwistScroll = true;
        neuralBand.setTwistScroll(true);
      }
    } else if (this.lastTwistScroll !== false && this.twistOffTimer === null) {
      this.twistOffTimer = setTimeout(() => {
        this.twistOffTimer = null;
        if (neuralBandTwistScrollSetting.get() || bandTwistWanted()) return;
        this.lastTwistScroll = false;
        neuralBand.setTwistScroll(false);
      }, TWIST_OFF_DELAY_MS);
    }
    const haptics = neuralBandHapticsSetting.get();
    if (haptics !== this.lastHaptics) {
      this.lastHaptics = haptics;
      neuralBand.setGestureHaptics(haptics);
    }
    const enabled = neuralBandEnabledSetting.get();
    if (enabled !== this.lastEnabled) {
      this.lastEnabled = enabled;
      if (enabled) neuralBand.connect();
      else neuralBand.disconnect();
    }
  }

  private handleEvent(event: NeuralBandEvent): void {
    switch (event.type) {
      case "status": {
        const { type: _type, ...status } = event;
        const previous = this.status;
        this.status = status;
        if (previous.state !== status.state) {
          this.host.appendLog(`Neural Band: ${status.state}${status.message ? ` (${status.message})` : ""}`);
          if (status.state !== "connected") this.releaseHolds();
        }
        this.updateBattery(status);
        return;
      }
      case "log":
        this.host.appendLog(event.text);
        return;
      case "gesture":
        this.handleGesture(event.gesture, event.finger);
        return;
      case "handwriting":
        // What someone writes is never logged.
        if (!this.handwritingListener) return;
        this.lastCharacterAtMs = Date.now();
        if (event.symbol && this.handwritingListener.symbol) {
          this.handwritingListener.symbol(event.symbol.index, event.symbol.symbol, event.symbol.letters);
        } else {
          this.handwritingListener.text(event.text);
        }
        return;
      case "handwriting-state": {
        if (event.problem) this.host.appendLog(`Neural Band: handwriting ${event.phase}: ${event.problem}`);
        const listener = this.handwritingListener;
        if (!listener) return;
        const dialog = handwritingDialogPhase(event.phase, event.problem);
        listener.phase(dialog.phase, dialog.message);
        // The band ended it on its own (a refused setting, silence, a dropped link).
        if (dialog.phase === "stopped") this.handwritingListener = null;
        return;
      }
      default:
        return;
    }
  }

  private handleGesture(gesture: string, finger: number | undefined): void {
    if (!neuralBandEnabledSetting.get()) return;
    if (suppressedWhileWriting(gesture, this.handwritingListener !== null, Date.now() - this.lastCharacterAtMs)) return;
    // Screen off: only a double tap gets through, so a stray pinch while the
    // glasses sleep does nothing. Either finger wakes: back to the open app if
    // the screen went off within two minutes, else the home screen. (With band
    // standby on, only the middle finger reaches the band at all.)
    if (!shell.isScreenOn()) {
      if (!this.takesInput()) return;
      // The band may report a middle double tap as two middle taps: those wake too.
      const now = Date.now();
      const middleTap = gesture === "tap" && finger === NEURAL_BAND_MIDDLE_FINGER;
      const secondTap = middleTap && now - this.lastMiddleTapAtMs <= WAKE_TAP_GAP_MS;
      this.lastMiddleTapAtMs = middleTap && !secondTap ? now : 0;
      if (gesture === "double-tap" || secondTap) this.wakeFromBand();
      return;
    }
    if (gesture === "hold" && finger === NEURAL_BAND_MIDDLE_FINGER) {
      // A middle-finger hold turns the screen off (keeping the app in place); the
      // Handwriting dialog takes it instead (it switches the language).
      if (this.handwritingListener?.middleHold) {
        const listener = this.handwritingListener;
        this.runOnShell(() => { listener.middleHold?.(); return true; }, "handwriting language");
        return;
      }
      if (this.takesInput()) this.runOnShell(() => { shell.sleepKeepingPlace(); return true; }, "screen off");
      return;
    }
    if (gesture === "hold" && finger !== undefined && this.handwritingListener?.indexHold) {
      // The Handwriting dialog takes the index hold (its options) instead of the system menu.
      const listener = this.handwritingListener;
      this.runOnShell(() => { listener.indexHold?.(); return true; }, "handwriting options");
      return;
    }
    if (gesture === "hold" && finger !== undefined && shell.foregroundTakesBandHold?.()) {
      // The app draws with the held pinch (its pointer events); no menu over it.
      return;
    }
    if (gesture === "hold" && finger !== undefined) {
      // An index hold opens (or closes) the system menu at once.
      if (this.takesInput()) this.runOnShell(() => shell.toggleMenu(), "menu");
      return;
    }
    if (gesture === "release") {
      // A release always ends its hold, even if the display went away meanwhile.
      if (finger !== undefined && this.holding.delete(finger)) this.inject("long-press-release");
      return;
    }
    // The band reports a double tap as a tap and then a double tap: hold a
    // single tap briefly, and drop it if the double tap follows.
    if (gesture === "tap") {
      this.flushPendingTap();
      // The tap is held below to rule out a double tap; announce its touch-down now, as the
      // ring does, so games that act on it (Flappy's flap, Pinball's flipper) don't wait.
      // Apps that don't take touch-downs ignore it, and the click that follows doesn't act twice
      // (PressTracker).
      if (finger !== NEURAL_BAND_MIDDLE_FINGER && this.takesInput()) this.inject("ring-press");
      const timer = setTimeout(() => {
        if (this.pendingTap?.timer !== timer) return;
        this.pendingTap = null;
        this.dispatch("tap", finger);
      }, TAP_WAIT_MS);
      this.pendingTap = { finger, timer };
      return;
    }
    if (gesture === "double-tap" && this.pendingTap) {
      if (this.pendingTap.finger === finger) {
        clearTimeout(this.pendingTap.timer);
        this.pendingTap = null;
      } else {
        this.flushPendingTap();
      }
    }
    this.dispatch(gesture, finger);
  }

  /** Wake the screen from the band (a double tap, or the band waking from its standby). */
  wakeFromBand(): void {
    if (shell.isScreenOn()) return;
    this.runOnShell(() => shell.wakeResumingRecent(), "wake");
  }

  /** A held single tap goes through now (another gesture came first). */
  private flushPendingTap(): void {
    const pending = this.pendingTap;
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingTap = null;
    this.dispatch("tap", pending.finger);
  }

  private dispatch(gesture: string, finger: number | undefined): void {
    const kind = neuralBandInputFor(gesture, finger);
    if (!kind || !this.takesInput()) return;
    // A twist: what the screen in front takes it for, else scrolling.
    const onTurn = gesture === "dial-up" || gesture === "dial-down" ? bandTwistHandler() : null;
    if (onTurn) {
      onTurn(gesture === "dial-up" ? 1 : -1);
      return;
    }
    if (gesture === "tap" || gesture === "double-tap") {
      const middle = finger === NEURAL_BAND_MIDDLE_FINGER;
      noteBandGesture(`${middle ? "middle" : "index"}-${gesture === "tap" ? "tap" : "double-tap"}`);
    }
    if (kind === "menu") this.runOnShell(() => shell.toggleMenu(), "menu");
    // Middle double tap: the hub.
    else if (kind === "home") {
      this.runOnShell(() => {
        if (!shell.isHomeInFront()) shell.goHome();
        return true;
      }, "home");
    }
    else this.inject(kind);
  }

  /**
   * The band's level in the shell's battery levels, beside the glasses', ring's and watch's
   * (top bar, Glanceboard, phone). Like the watch's, it exists only while the band is there.
   */
  private updateBattery(status: NeuralBandStatus): void {
    const { band, bandCharging } = neuralBandBatteryLevel(status);
    const current = shell.getBatteryLevels();
    if (current.band === band && current.bandCharging === bandCharging) return;
    const wasKnown = current.band !== null;
    shell.setBatteryLevels({ band, bandCharging });
    if (band !== null) this.host.appendLog(`Neural Band: battery ${band}%${bandCharging ? " (charging)" : ""}`);
    else if (wasKnown) this.host.appendLog("Neural Band: battery unknown");
    this.host.batteryChanged();
  }

  private releaseHolds(): void {
    for (const _finger of this.holding) this.inject("long-press-release");
    this.holding.clear();
  }

  private takesInput(): boolean {
    return this.host.takesInput();
  }

  /** A band-only action on the shell, in order with the injected gestures. */
  private runOnShell(action: () => boolean, name = "action"): void {
    this.queue = this.queue
      .then(() => {
        shell.noteUserActivity();
        action();
      })
      .catch((error) => this.host.appendLog(`Neural Band: ${name} failed: ${(error as Error)?.message ?? String(error)}`));
  }

  private inject(kind: WearRemoteInputKind): void {
    this.queue = this.queue
      .then(() => this.host.injectInput(kind))
      .catch((error) => this.host.appendLog(`Neural Band: ${kind} failed: ${(error as Error)?.message ?? String(error)}`));
  }
}
