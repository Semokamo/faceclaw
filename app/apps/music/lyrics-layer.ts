import { GrayImage, type UiFont } from "../../graphics/image";
import { wrapText } from "../../graphics/textwrap";
import { getDefaultLargeFont, getDefaultMediumFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { mediaControllerBridge } from "../../native/media-controller";
import { type InputEvent } from "../../ui/gestures";
import { type Layer, type LayerContext } from "../../ui/layers";
import { lineStep } from "../../ui/metrics";
import { currentLyricIndex, lyricsFor, songKey, verseTarget, type Lyrics } from "./lyrics";

/** Repaints while lyrics follow the song: often enough that a line changes on time. */
const FOLLOW_INTERVAL_MS = 250;
/** Lines of the current lyric shown (it wraps), and of each neighbour. */
const CURRENT_MAX_LINES = 3;
const NEIGHBOUR_MAX_LINES = 2;
/** Synced lines shown before and after the current one. */
const LINES_BEFORE = 1;
const LINES_AFTER = 2;
const BLOCK_GAP = 10;
const CURRENT_VALUE = 255;
const NEAR_VALUE = 140;
const FAR_VALUE = 80;
const NOTE_VALUE = 110;
/** An empty synced line is a pause in the singing. */
const PAUSE_MARK = "♪";
/** Unsynced lyrics: lines moved per scroll. */
const PLAIN_SCROLL_LINES = 2;

type Block = { lines: string[]; font: UiFont; value: number };

/**
 * Music's "Lyrics only" mode: nothing but the song's words, the line being sung
 * large and bright in the middle, the one before and the next two dimmer around
 * it. Lyrics without timing scroll by hand. Tap: play or pause; swipes: skip;
 * back: leave the mode.
 */
export class LyricsLayer implements Layer {
  readonly acceptsDirectional = true;
  private song = "";
  private lyrics: Lyrics | null = null;
  private problem = "";
  private plainTop = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  /** onClosed runs once, when the layer leaves the stack. */
  constructor(
    private readonly requestRender: () => void,
    private readonly onClosed: () => void = () => {},
  ) {}

  paint(ctx: LayerContext): GrayImage {
    const { width, height, padding } = ctx.stack.getBaseSize();
    const image = new GrayImage(width, height, 0);
    this.timer ??= setInterval(() => this.requestRender(), FOLLOW_INTERVAL_MS);
    const media = mediaControllerBridge.snapshot();
    const area = { x: padding.left, y: padding.top, width: width - padding.left - padding.right, height: height - padding.top - padding.bottom };
    if (!media.available || !media.title) return this.note(image, area, "Nothing playing");
    this.load(media.title, media.artist, media.album, media.durationMs);
    if (this.problem) return this.note(image, area, this.problem);
    if (!this.lyrics) return this.note(image, area, "Finding lyrics...");
    if (this.lyrics.synced.length) {
      this.paintSynced(image, area, media.positionMs);
      return image;
    }
    if (this.lyrics.plain.some(Boolean)) {
      this.paintPlain(image, area);
      return image;
    }
    return this.note(image, area, "No lyrics for this song");
  }

  private load(title: string, artist: string, album: string, durationMs: number): void {
    const song = songKey(title, artist);
    if (song === this.song) return;
    this.song = song;
    this.lyrics = null;
    this.problem = "";
    this.plainTop = 0;
    lyricsFor(title, artist, album, durationMs)
      .then((lyrics) => { if (this.song === song) this.lyrics = lyrics; })
      .catch((error) => { if (this.song === song) this.problem = String((error as Error)?.message ?? error); })
      .finally(() => this.requestRender());
  }

  private paintSynced(image: GrayImage, area: Area, positionMs: number): void {
    const lines = this.lyrics!.synced;
    const index = currentLyricIndex(lines, positionMs);
    const large = getDefaultLargeFont();
    const medium = getDefaultMediumFont();
    const text = (at: number): string => (at < 0 ? "" : lines[at]?.text || PAUSE_MARK);
    const block = (at: number, font: UiFont, value: number, maxLines: number): Block | null => {
      if (at >= lines.length || (at < 0 && at !== index)) return null;
      const wrapped = wrapText(font, at < 0 ? PAUSE_MARK : text(at), area.width).slice(0, maxLines);
      return { lines: wrapped, font, value };
    };
    const current = block(index, large, CURRENT_VALUE, CURRENT_MAX_LINES)!;
    const before: Block[] = [];
    for (let at = index - 1; at >= index - LINES_BEFORE; at--) {
      const neighbour = block(at, medium, FAR_VALUE, NEIGHBOUR_MAX_LINES);
      if (neighbour) before.unshift(neighbour);
    }
    const after: Block[] = [];
    for (let at = index + 1; at <= index + LINES_AFTER; at++) {
      const neighbour = block(at, medium, at === index + 1 ? NEAR_VALUE : FAR_VALUE, NEIGHBOUR_MAX_LINES);
      if (neighbour) after.push(neighbour);
    }
    // The current line's middle sits a little above the window's, so more of what comes next shows.
    const centre = area.y + Math.round(area.height * 0.42);
    let y = centre - Math.round(blockHeight(current) / 2);
    drawBlock(image, current, area, y);
    let below = y + blockHeight(current) + BLOCK_GAP;
    for (const neighbour of after) {
      if (below + blockHeight(neighbour) > area.y + area.height) break;
      drawBlock(image, neighbour, area, below);
      below += blockHeight(neighbour) + BLOCK_GAP;
    }
    for (let i = before.length - 1; i >= 0; i--) {
      const neighbour = before[i]!;
      y -= blockHeight(neighbour) + BLOCK_GAP;
      if (y < area.y) break;
      drawBlock(image, neighbour, area, y);
    }
  }

  private paintPlain(image: GrayImage, area: Area): void {
    const medium = getDefaultMediumFont();
    const wrapped = this.lyrics!.plain.flatMap((line) => (line ? wrapText(medium, line, area.width) : [""]));
    this.plainTop = Math.max(0, Math.min(this.plainTop, wrapped.length - 1));
    let y = area.y;
    for (let at = this.plainTop; at < wrapped.length && y + medium.lineHeight <= area.y + area.height; at++) {
      const line = wrapped[at]!;
      image.drawText(medium, area.x + Math.round((area.width - medium.measureText(line)) / 2), y, line, CURRENT_VALUE);
      y += lineStep(medium);
    }
  }

  private note(image: GrayImage, area: Area, text: string): GrayImage {
    const small = getDefaultSmallFont();
    const lines = wrapText(small, text, area.width);
    let y = area.y + Math.round((area.height - lines.length * lineStep(small)) / 2);
    for (const line of lines) {
      image.drawText(small, area.x + Math.round((area.width - small.measureText(line)) / 2), y, line, NOTE_VALUE);
      y += lineStep(small);
    }
    return image;
  }

  async handleInput(event: InputEvent, ctx: LayerContext): Promise<void> {
    const media = mediaControllerBridge.snapshot();
    switch (event.type) {
      case "double-click":
        ctx.stack.pop();
        return;
      case "click":
        if (media.canPlayPause) await mediaControllerBridge.playPause();
        break;
      case "swipe-right":
        if (media.canSkipNext) await mediaControllerBridge.skipNext();
        break;
      case "swipe-left":
        if (media.canSkipPrevious) await mediaControllerBridge.skipPrevious();
        break;
      case "scroll-up":
      case "swipe-up":
      case "scroll-down":
      case "swipe-down": {
        const forward = event.type === "scroll-down" || event.type === "swipe-down";
        // Synced lyrics: jump the song to the next or previous verse. Plain ones scroll.
        const synced = this.lyrics?.synced ?? [];
        if (synced.length && mediaControllerBridge.seekTo && media.positionMs >= 0) {
          const target = verseTarget(synced, media.positionMs, forward ? 1 : -1);
          if (target !== null) await mediaControllerBridge.seekTo(target);
        } else {
          this.plainTop += forward ? PLAIN_SCROLL_LINES : -PLAIN_SCROLL_LINES;
        }
        break;
      }
      default:
        return;
    }
    ctx.actions.requestRender();
  }

  onRemoved(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.onClosed();
  }
}

type Area = { x: number; y: number; width: number; height: number };

function blockHeight(block: Block): number {
  return block.lines.length * lineStep(block.font);
}

/** Each line centred. */
function drawBlock(image: GrayImage, block: Block, area: Area, top: number): void {
  let y = top;
  for (const line of block.lines) {
    image.drawText(block.font, area.x + Math.round((area.width - block.font.measureText(line)) / 2), y, line, block.value);
    y += lineStep(block.font);
  }
}
