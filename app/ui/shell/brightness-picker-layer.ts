import type { GrayImage } from "../../graphics/image";
import { getDefaultSmallFont } from "../../graphics/ui-fonts";
import { clamp } from "../../util/numeric-util";
import { brightnessSetting, brightnessSettingToLevel, type BrightnessSetting } from "../dashboard-settings";
import { GESTURE_CLICK, GESTURE_DOUBLE_CLICK, GESTURE_SCROLL, gestureHints, type InputEvent } from "../gestures";
import type { Layer, LayerContext, PaintBelow } from "../layers";
import { appViewportRect, SHELL_OPAQUE_BLACK } from "./geometry";
import { wantBandTwist } from "../../native/band-twist-demand";

const DIALOG_WIDTH = 272;
const BAR_WIDTH = 12;
/** The bar's height where the window has room (the G2's); it shrinks to fit a shorter one, down to MIN_BAR_HEIGHT. */
const BAR_HEIGHT = 100;
const MIN_BAR_HEIGHT = 24;
/** Clear space kept above and below the dialog in the window. */
const MARGIN_Y = 4;
/** Where a scroll starts when the brightness was Auto. */
const FROM_AUTO_LEVEL = 50;

/** Brightness changes by this much a step. */
const BRIGHTNESS_STEP = 10;
const MIN_LEVEL = 2;
const MAX_LEVEL = 100;

/** One step brighter or dimmer; from Auto, it switches to manual, starting in the middle. */
export function stepBrightness(direction: 1 | -1): void {
  const level = brightnessSettingToLevel(brightnessSetting.get()) ?? FROM_AUTO_LEVEL;
  const next = clamp((level === MIN_LEVEL ? 0 : level) + direction * BRIGHTNESS_STEP, MIN_LEVEL, MAX_LEVEL);
  if (next !== level) brightnessSetting.set(String(next) as BrightnessSetting);
}

/** Manual brightness changes apply immediately so the wearer can judge the level. */
export class BrightnessPickerLayer implements Layer {
  /** While it's up, the band's pinch-and-twist turns the brightness (it scrolls). */
  private readonly releaseTwist = wantBandTwist("brightness");

  constructor(private readonly onClosed: () => void) {}

  onRemoved(): void {
    this.releaseTwist();
    this.onClosed();
  }

  paint(_ctx: LayerContext, paintBelow: PaintBelow): GrayImage {
    const image = paintBelow();
    const font = getDefaultSmallFont();
    const viewport = appViewportRect("min");
    const chrome = 3 * font.lineHeight + 56;
    const barHeight = clamp(viewport.height - 2 * MARGIN_Y - chrome, MIN_BAR_HEIGHT, BAR_HEIGHT);
    const height = barHeight + chrome;
    const left = viewport.x + Math.round((viewport.width - DIALOG_WIDTH) / 2);
    const top = viewport.y + Math.round((viewport.height - height) / 2);
    image.fillRect(left, top, DIALOG_WIDTH, height, SHELL_OPAQUE_BLACK);
    image.drawRect(left, top, DIALOG_WIDTH, height, 110);

    const centeredText = (text: string, y: number, value: number) => {
      image.drawText(font, left + Math.round((DIALOG_WIDTH - font.measureText(text)) / 2), y, text, value);
    };
    centeredText("Brightness", top + 12, 235);
    const barX = left + Math.round((DIALOG_WIDTH - BAR_WIDTH) / 2);
    const barY = top + font.lineHeight + 24;
    const level = brightnessSettingToLevel(brightnessSetting.get());
    image.drawRect(barX - 2, barY - 2, BAR_WIDTH + 4, barHeight + 4, 150);
    const filledHeight = Math.round(barHeight * (level ?? 0) / 100);
    image.fillRect(barX, barY + barHeight - filledHeight, BAR_WIDTH, filledHeight, 255);
    image.drawText(font, barX + BAR_WIDTH + 12, barY + Math.round((barHeight - font.lineHeight) / 2),
      level === null ? "Auto" : `${level}%`, 235);
    centeredText(gestureHints([[GESTURE_SCROLL, "adjust"]]), barY + barHeight + 12, 150);
    centeredText(gestureHints([[`${GESTURE_CLICK} / ${GESTURE_DOUBLE_CLICK}`, "confirm"]]),
      barY + barHeight + font.lineHeight + 16, 150);
    return image;
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    switch (event.type) {
      case "scroll-up":
      case "scroll-down":
        stepBrightness(event.type === "scroll-up" ? 1 : -1);
        return;
      case "click":
      case "double-click":
        ctx.stack.pop();
        return;
      default:
        return;
    }
  }
}
