import { type GrayImage } from "../../graphics/image";
import { truncateText, wrapText } from "../../graphics/textwrap";
import { mediaControllerBridge, type MediaQueueItem } from "../../native/media-controller";
import { lineStep } from "../../ui/metrics";
import { glanceFont } from "../glanceboard/glance-font";
import { type GlanceWidget } from "../glanceboard/widget";

const PAD = 8;
const TITLE_MAX_LINES = 2;
const TEXT_VALUE = 230;
const HINT_VALUE = 120;
const BAR_HEIGHT = 4;
const BAR_BORDER = 80;
const BAR_FILL = 200;
const BAR_GAP = 10;
/** Repaint for the progress bar while playing. */
const PROGRESS_REFRESH_MS = 1000;
/** The playlist under the progress bar: its gap, row colours, and how long a fetch is reused. */
const QUEUE_GAP = 10;
const QUEUE_TEXT = 130;
const QUEUE_ACTIVE_TEXT = 235;
const QUEUE_REFRESH_MS = 3_000;

/** The hub's music card: what is playing, by whom, and how far along. A tap opens Music. */
export class MusicCard implements GlanceWidget {
  private unsubscribe: (() => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private queue: MediaQueueItem[] = [];
  private queueAt = 0;

  start(requestRender: () => void): void {
    this.stop();
    this.unsubscribe = mediaControllerBridge.onStateChange(() => requestRender());
    this.timer = setInterval(() => {
      if (mediaControllerBridge.snapshot().playbackState === "playing") requestRender();
    }, PROGRESS_REFRESH_MS);
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  paint(image: GrayImage): void {
    const small = glanceFont.small();
    const large = glanceFont.large();
    const width = image.width - 2 * PAD;
    const media = mediaControllerBridge.snapshot();
    let y = PAD;
    if (!media.accessEnabled || !media.available || !media.title) {
      image.drawText(small, PAD, y, "Nothing playing", HINT_VALUE);
      image.drawText(small, PAD, y + lineStep(small), "Tap to open Music", HINT_VALUE);
      return;
    }
    image.drawText(small, PAD, y, media.playbackState === "playing" ? "Playing" : "Paused", HINT_VALUE);
    y += lineStep(small);
    for (const line of wrapText(large, media.title, width).slice(0, TITLE_MAX_LINES)) {
      image.drawText(large, PAD, y, line, TEXT_VALUE);
      y += lineStep(large);
    }
    if (media.artist) {
      image.drawText(small, PAD, y, truncateText(small, media.artist, width), TEXT_VALUE);
      y += lineStep(small);
    }
    if (media.durationMs > 0 && media.positionMs >= 0) {
      y += BAR_GAP;
      const filled = Math.round(width * Math.min(1, media.positionMs / media.durationMs));
      image.drawRect(PAD, y, width, BAR_HEIGHT, BAR_BORDER);
      image.fillRect(PAD, y, filled, BAR_HEIGHT, BAR_FILL);
      y += BAR_HEIGHT;
    }
    this.paintQueue(image, small, y + QUEUE_GAP, width);
  }

  /** As many songs of the playlist as fit, the playing one second from the top. */
  private paintQueue(image: GrayImage, font: ReturnType<typeof glanceFont.small>, top: number, width: number): void {
    const now = Date.now();
    if (now - this.queueAt > QUEUE_REFRESH_MS) {
      this.queue = mediaControllerBridge.getQueue();
      this.queueAt = now;
    }
    const step = lineStep(font);
    const rows = Math.floor((image.height - PAD - top) / step);
    if (rows <= 0 || !this.queue.length) return;
    const active = Math.max(0, this.queue.findIndex((item) => item.active));
    const first = Math.max(0, Math.min(active - 1, this.queue.length - rows));
    for (let row = 0; row < rows && first + row < this.queue.length; row++) {
      const index = first + row;
      const item = this.queue[index]!;
      const label = `${index + 1}. ${item.title || "Unknown title"}`;
      image.drawText(font, PAD, top + row * step, truncateText(font, label, width), item.active ? QUEUE_ACTIVE_TEXT : QUEUE_TEXT);
    }
  }
}
