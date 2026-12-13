import { GrayImage } from "../../graphics/image";
import { getDefaultMediumFont } from "../../graphics/ui-fonts";
import { type InputEvent } from "../../ui/gestures";
import type { Layer, LayerContext, PaintBelow } from "../../ui/layers";
import { CONTEXT_MENU_DIM } from "../../ui/menu";
import { reactionText } from "./chat-view";

/** The reactions offered, in order: love, laughter, poker face, thinking, sad. All are Telegram defaults. */
export const QUICK_REACTIONS = ["❤", "🤣", "😐", "🤔", "😢"] as const;

const PILL_PAD_X = 10;
const PILL_PAD_Y = 6;
const PILL_GAP = 8;
const PILL_RADIUS = 10;
const BOTTOM_MARGIN = 16;
const PILL_FILL = 0;
const PILL_BORDER = 90;
const CHOSEN_BORDER = 230;
const CHOSEN_FILL = 40;
const MINE_TEXT = 255;
const OTHER_TEXT = 190;

/**
 * A row of reactions over the chat. Left and right move (scroll too), a tap gives the
 * reaction (or takes it back, when it's already mine), double tap closes.
 */
export class ReactionPickerLayer implements Layer {
  readonly acceptsDirectional = true;
  readonly dimUnderneath = CONTEXT_MENU_DIM;
  private index = 0;

  constructor(private readonly mine: ReadonlySet<string>, private readonly onPick: (emoji: string) => void) {}

  paint(ctx: LayerContext, paintBelow: PaintBelow): GrayImage {
    const image = paintBelow();
    const font = getDefaultMediumFont();
    const { width, height } = ctx.stack.getBaseSize();
    const labels = QUICK_REACTIONS.map((emoji) => reactionText(font, emoji));
    const widths = labels.map((label) => font.measureText(label) + 2 * PILL_PAD_X);
    const total = widths.reduce((sum, w) => sum + w, 0) + PILL_GAP * (labels.length - 1);
    const pillHeight = font.lineHeight + 2 * PILL_PAD_Y;
    let x = Math.round((width - total) / 2);
    const y = height - pillHeight - BOTTOM_MARGIN;
    labels.forEach((label, i) => {
      const chosen = i === this.index;
      image.fillRoundedRect(x, y, widths[i]!, pillHeight, chosen ? CHOSEN_FILL : PILL_FILL, PILL_RADIUS);
      image.drawRoundedRect(x, y, widths[i]!, pillHeight, chosen ? CHOSEN_BORDER : PILL_BORDER, PILL_RADIUS);
      if (chosen) image.drawRoundedRect(x + 1, y + 1, widths[i]! - 2, pillHeight - 2, CHOSEN_BORDER, PILL_RADIUS - 1);
      image.drawText(font, x + PILL_PAD_X, y + PILL_PAD_Y, label, this.mine.has(QUICK_REACTIONS[i]!) || chosen ? MINE_TEXT : OTHER_TEXT);
      x += widths[i]! + PILL_GAP;
    });
    return image;
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    const last = QUICK_REACTIONS.length - 1;
    switch (event.type) {
      case "swipe-left":
      case "scroll-up":
        this.index = Math.max(0, this.index - 1);
        break;
      case "swipe-right":
      case "scroll-down":
        this.index = Math.min(last, this.index + 1);
        break;
      case "click":
        ctx.stack.pop();
        this.onPick(QUICK_REACTIONS[this.index]!);
        break;
      case "double-click":
        ctx.stack.pop();
        break;
      default:
        return;
    }
    ctx.actions.requestRender();
  }
}
