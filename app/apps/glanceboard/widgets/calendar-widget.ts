import { type GrayImage } from "../../../graphics/image";
import { renderIcon, type IconName } from "../../../graphics/icons";
import { truncateText } from "../../../graphics/textwrap";
import { hasCalendarPermission } from "../../../native/calendar-permissions";
import { getCalendarReadState, onCalendarChanged, readUpcomingEvents, type CalendarEvent } from "../../../native/calendar";
import { lineStep } from "../../../ui/metrics";
import { formatEventTime } from "../../calendar/calendar";
import { endTimeLabel, spanLabel, spansDays } from "../../calendar/event-days";
import { glanceFont } from "../glance-font";
import { type GlanceWidget } from "../widget";

const PAD = 8;
/** Between an icon and its text, rows of one event, and events. */
const ICON_GAP = 8;
const ROW_GAP = 2;
const BLOCK_GAP = 10;
const TITLE_VALUE = 235;
const DETAIL_VALUE = 190;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** A row fits while its glyph line clears this margin above the bottom edge. */
const BOTTOM_MARGIN = 2;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * What is next on the calendar, one block per event: its title, place and
 * time, each behind an icon, as many as fit.
 * Reads the same cached provider query as the
 * Calendar app; a minute tick keeps the countdown honest and lets the
 * 30-second cache refresh on its own.
 */
export class CalendarWidget implements GlanceWidget {
  private tick: ReturnType<typeof setInterval> | null = null;
  private unsubscribe: (() => void) | null = null;

  start(requestRender: () => void): void {
    this.stop();
    this.unsubscribe = onCalendarChanged(requestRender);
    this.tick = setInterval(requestRender, MINUTE_MS);
  }

  stop(): void {
    if (this.tick !== null) clearInterval(this.tick);
    this.tick = null;
    this.unsubscribe?.();
    this.unsubscribe = null;
  }

  paint(image: GrayImage): void {
    const small = glanceFont.small();
    const medium = glanceFont.medium();
    const step = lineStep(small);

    if (!hasCalendarPermission()) {
      image.drawText(small, PAD, PAD, "Calendar", 150);
      image.drawText(small, PAD, PAD + step + 4, "Calendar permission needed", 140);
      image.drawText(small, PAD, PAD + 2 * step + 4, "Open the Calendar app to grant it", 100);
      return;
    }
    const nowMs = Date.now();
    // Events still in progress count; the provider's window starts at "now",
    // so the list can include an event that began earlier and is still on.
    const events = readUpcomingEvents().filter((event) => event.endMs > nowMs);
    if (!events.length) {
      image.drawText(small, PAD, PAD, "Calendar", 150);
      const state = getCalendarReadState();
      image.drawText(small, PAD, PAD + step + 4, state === "loading" ? "Loading calendar..."
        : state === "error" ? "Calendar unavailable" : "No upcoming events", 140);
      return;
    }

    // Each event as a block: title, place (when there is one) and time, each
    // behind its icon, as many blocks as fit.
    const iconSize = medium.lineHeight;
    const rowStep = lineStep(medium) + ROW_GAP;
    const labelX = PAD + iconSize + ICON_GAP;
    const labelWidth = image.width - labelX - PAD;
    let y = PAD;
    for (const event of events) {
      const rows: Array<{ icon: IconName; text: string; value: number }> = [
        { icon: "calendar", text: event.title || "(untitled)", value: TITLE_VALUE },
      ];
      if (event.location.trim()) rows.push({ icon: "map-pin", text: event.location.replace(/\s+/g, " "), value: DETAIL_VALUE });
      rows.push({ icon: "clock", text: blockTime(event, nowMs), value: DETAIL_VALUE });
      // The title must fit with at least one more row, else stop.
      if (y + 2 * rowStep > image.height - BOTTOM_MARGIN + ROW_GAP) break;
      for (const row of rows) {
        if (y + medium.lineHeight > image.height - BOTTOM_MARGIN) break;
        const glyph = renderIcon(row.icon, iconSize);
        if (glyph) image.drawImage(glyph, PAD, y);
        image.drawText(medium, labelX, y, truncateText(medium, row.text, labelWidth), row.value);
        y += rowStep;
      }
      y += BLOCK_GAP;
    }
  }
}

/** "10:00 - 10:30", "Now - 10:30", "Tmr 14:00 - 14:30", "Mon 9:00 - 10:00", "All day". */
function blockTime(event: CalendarEvent, nowMs: number): string {
  const dayDelta = dayDeltaFromToday(event.startMs);
  const day = dayDelta <= 0 ? "" : dayDelta === 1 ? "Tmr " : `${WEEKDAYS[new Date(event.startMs).getDay()]} `;
  if (event.allDay) return spansDays(event) ? spanLabel(event) : `${day}All day`.trim();
  const end = endTimeLabel(event, Math.max(nowMs, event.startMs), formatEventTime);
  if (event.startMs <= nowMs) return `Now - ${end}`;
  return `${day}${formatEventTime(event.startMs)} - ${end}`;
}

function dayDeltaFromToday(timestampMs: number): number {
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return Math.round((midnight(new Date(timestampMs)) - midnight(new Date())) / (24 * HOUR_MS));
}
