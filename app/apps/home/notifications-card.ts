import { type GrayImage } from "../../graphics/image";
import { truncateText, wrapText } from "../../graphics/textwrap";
import { onAndroidNotificationsChanged, readActiveNotifications } from "../../native/notification-icons";
import { lineStep } from "../../ui/metrics";
import { glanceFont } from "../glanceboard/glance-font";
import { type GlanceWidget } from "../glanceboard/widget";

const PAD = 8;
/** Space between two notifications, with a faint line across its middle. */
const GAP = 16;
const DIVIDER_VALUE = 60;
/** Lines of a notification's text under its app and title. */
const TEXT_LINES = 2;
/** Text past this many characters cannot fit in TEXT_LINES, so it is never wrapped. */
const MAX_TEXT_CHARS = 160;
const TITLE_VALUE = 235;
const TEXT_VALUE = 200;
const HINT_VALUE = 120;
const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;

/**
 * The home screen's notifications card: the newest notifications, newest first. Its text is
 * a size up from the other cards (the medium font, the title in large) to read at a glance.
 */
export class NotificationsCard implements GlanceWidget {
  private unsubscribe: (() => void) | null = null;

  start(requestRender: () => void): void {
    this.stop();
    this.unsubscribe = onAndroidNotificationsChanged(requestRender);
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  paint(image: GrayImage): void {
    const title = glanceFont.large();
    const body = glanceFont.medium();
    const small = glanceFont.small();
    const width = image.width - 2 * PAD;
    const bottom = image.height - PAD;
    let y = PAD;
    // Read only as many as could fit (each takes at least its app line and title).
    const fits = Math.max(1, Math.ceil((bottom - y) / (lineStep(small) + lineStep(title) + GAP)));
    const notifications = readActiveNotifications(fits)
      .filter((notification) => !notification.foregroundService)
      .sort((a, b) => (b.postTime || b.when) - (a.postTime || a.when));
    if (!notifications.length) {
      image.drawText(body, PAD, y, "No notifications", HINT_VALUE);
      return;
    }
    for (const [position, notification] of notifications.entries()) {
      const heading = (notification.title || notification.appName).slice(0, MAX_TEXT_CHARS);
      const text = (notification.bigText || notification.text || notification.lines.join(" "))
        .slice(0, MAX_TEXT_CHARS)
        .replace(/\s+/g, " ")
        .trim();
      const meta = `${notification.appName} · ${age(notification.postTime || notification.when)}`;
      if (y + small.lineHeight + title.lineHeight > bottom) break;
      // Only between two that are both shown: never a line under the last.
      if (position > 0) image.fillRect(PAD, y - Math.ceil(GAP / 2), width, 1, DIVIDER_VALUE);
      image.drawText(small, PAD, y, truncateText(small, meta, width), HINT_VALUE);
      y += lineStep(small);
      image.drawText(title, PAD, y, truncateText(title, heading, width), TITLE_VALUE);
      y += lineStep(title);
      const wrapped = text && text !== heading ? wrapText(body, text, width) : [];
      const lines = wrapped.slice(0, TEXT_LINES);
      for (const [index, line] of lines.entries()) {
        if (y + body.lineHeight > bottom) return;
        const last = index === TEXT_LINES - 1 && wrapped.length > TEXT_LINES;
        image.drawText(body, PAD, y, last ? truncateText(body, `${line}…`, width) : line, TEXT_VALUE);
        y += lineStep(body);
      }
      y += GAP;
    }
  }
}

/** "now", "5m", "3h", "2d". */
function age(timeMs: number): string {
  if (!timeMs) return "";
  const minutes = Math.floor((Date.now() - timeMs) / MS_PER_MINUTE);
  if (minutes < 1) return "now";
  if (minutes < MINUTES_PER_HOUR) return `${minutes}m`;
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  return hours < HOURS_PER_DAY ? `${hours}h` : `${Math.floor(hours / HOURS_PER_DAY)}d`;
}
