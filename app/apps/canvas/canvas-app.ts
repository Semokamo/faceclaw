import { GrayImage } from "../../graphics/image";
import { getDefaultSmallFont } from "../../graphics/ui-fonts";
import { addCompassListener, setCompassEnabled } from "../../native/compass";
import { addImuListener, imuPitchDegrees, setImuReportEnabled } from "../../native/imu";
import { calibrateHeading, normalizeHeading } from "../compass/calibration";
import { neuralBand, type BandPointerEvent } from "../../native/neural-band";
import { getStringSetting, setStringSetting } from "../../native/settings-store";
import { type InputEvent } from "../../ui/gestures";
import { type Layer, type LayerContext } from "../../ui/layers";
import { MenuLayer, type MenuItem } from "../../ui/menu";
import { createInProcessWindow, type InProcessAppOptions, type InProcessWindow } from "../../ui/shell/in-process-window";
import { shell } from "../../ui/shell/shell";
import { WINDOW_MENU_LAYOUT } from "../../ui/window-menu";

export const CANVAS_WINDOW_ID = "canvas";
export const CANVAS_SURFACE_ID = `window:${CANVAS_WINDOW_ID}`;

/**
 * Draw with the hand: the Neural Band's pointer mode turns wrist rotation into a cursor,
 * and a held index pinch puts the pen down. Release, move, pinch again to draw elsewhere.
 * A middle tap opens the options (undo, clear, center, which way the cursor moves).
 */

type Point = { x: number; y: number };

const INK = 255;
const CURSOR_VALUE = 160;
const HINT_VALUE = 110;
/** Cursor arms, in pixels from its centre. */
const CURSOR_ARM = 6;
/** Pen size: a stroke is drawn this many pixels wide (and the down cursor this big). */
const PEN_WIDTH = 2;
/** Cursor pixels per degree of wrist rotation, by speed. */
const SPEEDS = { slow: 6, normal: 10, fast: 16 } as const;
type Speed = keyof typeof SPEEDS;
const SPEED_ORDER: readonly Speed[] = ["slow", "normal", "fast"];
/** Which band axis moves the cursor sideways and which up/down, and their signs (tuned on the glasses). */
/** What moves the cursor: the band (wrist rotation) or the glasses (the head looking around). */
type Follow = "band" | "glasses";
type Mapping = { horizontalAxis: number; verticalAxis: number; flipX: boolean; flipY: boolean; speed: Speed; follow: Follow };
/**
 * On the glasses: axis 2 is the hand bending up/down, axis 1 the forearm twisting, so axis 0
 * is the hand swinging left/right. Up/down moves the cursor up/down, left/right sideways.
 */
const DEFAULT_MAPPING: Mapping = { horizontalAxis: 0, verticalAxis: 2, flipX: true, flipY: true, speed: "normal", follow: "band" };
/** Versioned: the first mapping (twist for up/down) isn't carried over. */
const MAPPING_KEY = "canvas.mapping.v2";
const AXES = 3;
/** Shown when the band sends no movement this long after Canvas opens. */
const NO_MOTION_MS = 3000;
/**
 * Following the glasses: looking up/down (their accelerometer) moves the cursor up/down, and
 * turning the head left/right (their compass, as Navigate uses) sideways.
 * Cursor pixels per degree, by speed (Speed), and the accelerometer stream's pace code.
 */
const GLASSES_SPEEDS = { slow: 8, normal: 14, fast: 22 } as const;
const IMU_REPORT_PACE = 200;
const COMPASS_OWNER = "canvas";

/** The signed turn from `from` to `to` (degrees, -180..180): positive is clockwise (to the right). */
function angleBetween(from: number, to: number): number {
  return ((to - from + 540) % 360) - 180;
}
/** Weight of each new glasses sample in the smoothed angles (both sensors are noisy). */
const GLASSES_SMOOTHING = 0.35;
const NO_BAND_TEXT = "No hand movement from the Neural Band: is it connected?";

function loadMapping(): Mapping {
  try {
    const saved = JSON.parse(getStringSetting(MAPPING_KEY, "{}"));
    const mapping = { ...DEFAULT_MAPPING, ...saved };
    if (mapping.horizontalAxis === mapping.verticalAxis || !(mapping.speed in SPEEDS) || (mapping.follow !== "band" && mapping.follow !== "glasses")) return DEFAULT_MAPPING;
    return mapping;
  } catch {
    return DEFAULT_MAPPING;
  }
}

function saveMapping(mapping: Mapping): void {
  setStringSetting(MAPPING_KEY, JSON.stringify(mapping));
}

class CanvasLayer implements Layer {
  // Swipes: left undoes, right recenters (up and down do nothing).
  readonly acceptsDirectional = true;
  private strokes: Point[][] = [];
  private cursor: Point | null = null;
  private pen = false;
  private size = { width: 0, height: 0 };
  private mapping = loadMapping();
  private stopPointer: (() => void) | null = null;
  private status = "";
  /** Following the glasses: the smoothed tilt, and the tilt the centre stands for. */
  private tilt: { pitch: number; heading: number | null } | null = null;
  private tiltZero: { pitch: number; heading: number | null } | null = null;
  private stopImu: (() => void) | null = null;
  /** When pointer mode was asked for, until the band's first movement arrives. */
  private waitingSince: number | null = null;
  private waitTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly requestRender: () => void) {}

  /** Pointer mode on (the window is open): null status, or why it can't draw. */
  start(): void {
    this.stopPointer?.();
    // The band's pointer gives the pen (a held pinch) either way; its movement only when followed.
    this.stopPointer = neuralBand.startPointer((event) => this.pointer(event));
    this.startGlasses();
    this.status = this.stopPointer ? "" : NO_BAND_TEXT;
    // No movement for a while: the band isn't connected, or isn't streaming its motion.
    this.waitingSince = Date.now();
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = setTimeout(() => {
      this.waitTimer = null;
      if (this.waitingSince === null || !this.stopPointer) return;
      this.status = NO_BAND_TEXT;
      this.requestRender();
    }, NO_MOTION_MS);
  }

  /** Following the glasses: their accelerometer stream on, its zero taken from the first sample. */
  private startGlasses(): void {
    this.stopImu?.();
    this.stopImu = null;
    if (this.mapping.follow !== "glasses") return;
    this.tilt = null;
    this.tiltZero = null;
    const off = addImuListener((reading) => this.glassesPitch(imuPitchDegrees(reading)));
    const offCompass = addCompassListener((event) => {
      if (event.headingDegrees >= 0) this.glassesHeading(normalizeHeading(calibrateHeading(event.headingDegrees)));
    });
    setImuReportEnabled(true, IMU_REPORT_PACE);
    setCompassEnabled(true, COMPASS_OWNER);
    this.stopImu = () => {
      off();
      offCompass();
      setImuReportEnabled(false, IMU_REPORT_PACE);
      setCompassEnabled(false, COMPASS_OWNER);
    };
  }

  private glassesPitch(pitch: number): void {
    const tilt = this.tilt ?? { pitch, heading: null };
    this.tilt = { ...tilt, pitch: tilt.pitch + (pitch - tilt.pitch) * GLASSES_SMOOTHING };
    this.glasses();
  }

  private glassesHeading(heading: number): void {
    const tilt = this.tilt ?? { pitch: 0, heading: null };
    // Around the circle: 359° to 1° is 2°, not 358°.
    const smoothed = tilt.heading === null ? heading : normalizeHeading(tilt.heading + angleBetween(tilt.heading, heading) * GLASSES_SMOOTHING);
    this.tilt = { ...tilt, heading: smoothed };
    if (this.tiltZero && this.tiltZero.heading === null) this.tiltZero = { ...this.tiltZero, heading: smoothed };
    this.glasses();
  }

  private glasses(): void {
    const tilt = this.tilt;
    if (!tilt) return;
    this.tiltZero ??= { ...tilt };
    if (this.waitingSince !== null) {
      this.waitingSince = null;
      this.status = "";
    }
    const scale = GLASSES_SPEEDS[this.mapping.speed];
    const { x, y } = this.center();
    const cursor = {
      x: Math.max(0, Math.min(this.size.width - 1,
        x + (tilt.heading === null || this.tiltZero.heading === null ? 0 : angleBetween(this.tiltZero.heading, tilt.heading)) * scale)),
      // Looking up moves the cursor up.
      y: Math.max(0, Math.min(this.size.height - 1, y - (tilt.pitch - this.tiltZero.pitch) * scale)),
    };
    this.cursor = cursor;
    if (this.pen) this.strokes.at(-1)?.push({ ...cursor });
    this.requestRender();
  }

  stop(): void {
    this.stopImu?.();
    this.stopImu = null;
    this.stopPointer?.();
    this.stopPointer = null;
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = null;
  }

  private pointer(event: BandPointerEvent): void {
    if (this.waitingSince !== null) {
      this.waitingSince = null;
      this.status = "";
    }
    const cursor = this.cursor ?? this.center();
    if (event.type === "pen") {
      this.pen = event.down;
      if (event.down) this.strokes.push([{ ...cursor }]);
    } else if (this.mapping.follow === "band") {
      const { horizontalAxis, verticalAxis, flipX, flipY, speed } = this.mapping;
      const scale = SPEEDS[speed];
      const dx = event.degrees[horizontalAxis]! * scale * (flipX ? -1 : 1);
      const dy = event.degrees[verticalAxis]! * scale * (flipY ? -1 : 1);
      cursor.x = Math.max(0, Math.min(this.size.width - 1, cursor.x + dx));
      cursor.y = Math.max(0, Math.min(this.size.height - 1, cursor.y + dy));
      if (this.pen) this.strokes.at(-1)?.push({ ...cursor });
    }
    this.cursor = cursor;
    this.requestRender();
  }

  /** The cursor to the middle, and the hand (or head) as it is now becomes the start. */
  private recenter(): void {
    this.cursor = this.center();
    this.tiltZero = this.tilt ? { ...this.tilt } : null;
    neuralBand.restartPointer();
  }

  private center(): Point {
    return { x: Math.round(this.size.width / 2), y: Math.round(this.size.height / 2) };
  }

  paint(ctx: LayerContext): GrayImage {
    const { width, height } = ctx.stack.getBaseSize();
    this.size = { width, height };
    const image = new GrayImage(width, height, 0);
    for (const stroke of this.strokes) {
      if (stroke.length === 1) image.fillRect(Math.round(stroke[0]!.x), Math.round(stroke[0]!.y), PEN_WIDTH, PEN_WIDTH, INK);
      for (let i = 1; i < stroke.length; i++) {
        const a = stroke[i - 1]!;
        const b = stroke[i]!;
        for (let offset = 0; offset < PEN_WIDTH; offset++) {
          image.drawLine(Math.round(a.x) + offset, Math.round(a.y), Math.round(b.x) + offset, Math.round(b.y), INK);
          image.drawLine(Math.round(a.x), Math.round(a.y) + offset, Math.round(b.x), Math.round(b.y) + offset, INK);
        }
      }
    }
    const cursor = this.cursor ?? this.center();
    const x = Math.round(cursor.x);
    const y = Math.round(cursor.y);
    if (this.pen) {
      image.fillRect(x - PEN_WIDTH, y - PEN_WIDTH, 2 * PEN_WIDTH + 1, 2 * PEN_WIDTH + 1, INK);
    } else {
      image.drawLine(x - CURSOR_ARM, y, x + CURSOR_ARM, y, CURSOR_VALUE);
      image.drawLine(x, y - CURSOR_ARM, x, y + CURSOR_ARM, CURSOR_VALUE);
    }
    const hint = this.status || (this.strokes.length ? "" : this.mapping.follow === "glasses"
      ? "Look around to move · pinch and hold to draw"
      : "Move your hand to move · pinch and hold to draw");
    if (hint) {
      const font = getDefaultSmallFont();
      image.drawText(font, Math.max(0, Math.round((width - font.measureText(hint)) / 2)), height - font.lineHeight - 4, hint, HINT_VALUE);
    }
    return image;
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    // A short pinch is a tap and a held one draws; only the middle finger (double-click) asks for the menu.
    if (event.type === "double-click") ctx.stack.push(new MenuLayer("Canvas", this.options(), WINDOW_MENU_LAYOUT));
    else if (event.type === "swipe-left") this.strokes.pop();
    else if (event.type === "swipe-right") this.recenter();
    else return;
    ctx.actions.requestRender();
  }

  private options(): MenuItem[] {
    const done = (ctx: LayerContext, change: () => void) => {
      change();
      ctx.stack.pop();
      ctx.actions.requestRender();
    };
    const remap = (change: (mapping: Mapping) => Mapping) => (ctx: LayerContext) =>
      done(ctx, () => {
        this.mapping = change(this.mapping);
        saveMapping(this.mapping);
      });
    return [
      { label: "Undo", onSelect: (ctx) => done(ctx, () => { this.strokes.pop(); }) },
      { label: "Clear", onSelect: (ctx) => done(ctx, () => { this.strokes = []; }) },
      {
        label: "Center cursor",
        onSelect: (ctx) => done(ctx, () => this.recenter()),
      },
      {
        label: `Follow: ${this.mapping.follow === "band" ? "Band" : "Glasses"}`,
        onSelect: (ctx) => done(ctx, () => {
          this.mapping = { ...this.mapping, follow: this.mapping.follow === "band" ? "glasses" : "band" };
          saveMapping(this.mapping);
          this.cursor = this.center();
          this.startGlasses();
        }),
      },
      { label: `Speed: ${this.mapping.speed}`, onSelect: remap((mapping) => ({ ...mapping, speed: SPEED_ORDER[(SPEED_ORDER.indexOf(mapping.speed) + 1) % SPEED_ORDER.length]! })) },
      { label: "Flip left/right", onSelect: remap((mapping) => ({ ...mapping, flipX: !mapping.flipX })) },
      { label: "Flip up/down", onSelect: remap((mapping) => ({ ...mapping, flipY: !mapping.flipY })) },
      {
        // Three band axes: step through which pair moves the cursor, for a band worn either way.
        label: "Use other wrist axes",
        onSelect: remap((mapping) => {
          const horizontalAxis = (mapping.horizontalAxis + 1) % AXES;
          const verticalAxis = horizontalAxis === mapping.verticalAxis ? (mapping.verticalAxis + 1) % AXES : mapping.verticalAxis;
          return { ...mapping, horizontalAxis, verticalAxis };
        }),
      },
      // The held pinch draws here, so the system menu is reached from these options.
      { label: "System menu", onSelect: (ctx) => { ctx.stack.pop(); shell.toggleMenu(); } },
      { label: "Close", onSelect: (ctx) => { ctx.stack.pop(); shell.closeForegroundWindow(); } },
    ];
  }
}

export function createCanvasAppWindow(options: InProcessAppOptions): InProcessWindow {
  // The layer repaints through the window, which is made after it.
  let render = (): void => {};
  const layer = new CanvasLayer(() => render());
  const app = createInProcessWindow({
    appId: "canvas",
    windowId: CANVAS_WINDOW_ID,
    title: "Canvas",
    iconLetter: "Ca",
    icon: "image",
    closeable: true,
    actions: options.actions,
    // Held pinches draw: they mustn't open the system menu.
    claimsLongPress: () => true,
    takesBandHold: () => true,
    onForegroundChanged: (foreground) => (foreground ? layer.start() : layer.stop()),
    baseLayer: layer,
    submitFrame: options.submitFrame,
    setSurfaceVisible: options.setSurfaceVisible,
    removeSurface: options.removeSurface,
    onClosed: () => {
      layer.stop();
      options.onClosed();
    },
  });
  render = app.requestRender;
  layer.start();
  return app;
}
