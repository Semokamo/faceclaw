import { GrayImage } from "../../graphics/image";
import { getDefaultLargeFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { type InputEvent } from "../../ui/gestures";
import type { Layer, LayerContext, PaintBelow } from "../../ui/layers";
import { CONTEXT_MENU_DIM } from "../../ui/menu";
import type { AudioPlayback } from "../../native/audio-file-player";

/** Nearer than menus (4), so the card stands out in front of the chat. */
const CARD_DEPTH = 12;
const CARD_WIDTH = 300;
const CARD_PAD = 14;
const CARD_RADIUS = 12;
const BAR_HEIGHT = 6;
const LINE_GAP = 8;
const CARD_FILL = 0;
const CARD_BORDER = 200;
const BAR_TRACK = 70;
const BAR_FILL = 255;
const TITLE = 255;
const HINT = 150;
/** How often the time and bar move while playing. */
const TICK_MS = 250;

/**
 * A voice message playing: a card nearer the eyes with who sent it, the time and a bar.
 * Back (double tap) or a tap stops it; it closes by itself at the end.
 */
export class VoicePlaybackLayer implements Layer {
  readonly depth = CARD_DEPTH;
  readonly dimUnderneath = CONTEXT_MENU_DIM;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ctx: LayerContext | null = null;
  private closed = false;

  constructor(private readonly playback: AudioPlayback, private readonly sender: string, private readonly onStop: () => void) {}

  paint(ctx: LayerContext, paintBelow: PaintBelow): GrayImage {
    this.ctx = ctx;
    this.timer ??= setInterval(() => this.tick(), TICK_MS);
    const image = paintBelow();
    const large = getDefaultLargeFont();
    const small = getDefaultSmallFont();
    const { width, height } = ctx.stack.getBaseSize();
    const cardWidth = Math.min(CARD_WIDTH, width - 2 * CARD_PAD);
    const cardHeight = CARD_PAD * 2 + large.lineHeight + LINE_GAP + BAR_HEIGHT + LINE_GAP + small.lineHeight;
    const x = Math.round((width - cardWidth) / 2);
    let y = Math.round((height - cardHeight) / 2);
    image.fillRoundedRect(x, y, cardWidth, cardHeight, CARD_FILL, CARD_RADIUS);
    image.drawRoundedRect(x, y, cardWidth, cardHeight, CARD_BORDER, CARD_RADIUS);
    y += CARD_PAD;
    const time = `${clock(this.playback.position)} / ${clock(this.playback.duration)}`;
    const inner = cardWidth - 2 * CARD_PAD;
    const title = fit(large, this.sender || "Voice message", inner - large.measureText(time) - LINE_GAP);
    image.drawText(large, x + CARD_PAD, y, title, TITLE);
    image.drawText(large, x + cardWidth - CARD_PAD - large.measureText(time), y, time, TITLE);
    y += large.lineHeight + LINE_GAP;
    const done = this.playback.duration > 0 ? Math.min(1, this.playback.position / this.playback.duration) : 0;
    image.fillRoundedRect(x + CARD_PAD, y, inner, BAR_HEIGHT, BAR_TRACK, BAR_HEIGHT / 2);
    if (done > 0) image.fillRoundedRect(x + CARD_PAD, y, Math.max(BAR_HEIGHT, Math.round(inner * done)), BAR_HEIGHT, BAR_FILL, BAR_HEIGHT / 2);
    y += BAR_HEIGHT + LINE_GAP;
    const hint = "Back to stop";
    image.drawText(small, x + Math.round((cardWidth - small.measureText(hint)) / 2), y, hint, HINT);
    return image;
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    if (event.type !== "double-click" && event.type !== "click") return;
    this.stop();
    ctx.stack.pop();
  }

  /** The message ended (or was stopped elsewhere): close the card. */
  ended(): void {
    if (this.closed) return;
    this.cleanup();
    this.ctx?.stack.remove(this);
    this.ctx?.actions.requestRender();
  }

  onRemoved(): void {
    this.cleanup();
  }

  private stop(): void {
    if (this.closed) return;
    this.cleanup();
    this.playback.stop();
    this.onStop();
  }

  private tick(): void {
    if (!this.playback.playing) {
      this.ended();
      return;
    }
    this.ctx?.actions.requestRender();
  }

  private cleanup(): void {
    this.closed = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }
}

function clock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function fit(font: { measureText(text: string): number }, text: string, width: number): string {
  if (font.measureText(text) <= width) return text;
  let cut = text;
  while (cut.length > 1 && font.measureText(`${cut}…`) > width) cut = cut.slice(0, -1);
  return `${cut}…`;
}
