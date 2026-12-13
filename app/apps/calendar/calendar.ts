import { getDefaultMediumFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { GrayImage, type UiFont } from "../../graphics/image";
import { wrapText, truncateText } from "../../graphics/textwrap";
import { clamp } from "../../util/numeric-util";
import { getCalendarReadState, readUpcomingEvents, type CalendarEvent } from "../../native/calendar";
import { timeFormatSetting } from "../../ui/dashboard-settings";
import { GESTURE_CLICK, type InputEvent } from "../../ui/gestures";
import { hasCalendarPermission } from "../../native/calendar-permissions";
import { type Layer, type LayerContext } from "../../ui/layers";
import { lineStep } from "../../ui/metrics";
import type { Viewport } from "../../ui/viewport";
import { formatHourMinute, MONTH_ABBREVIATIONS, WEEKDAY_ABBREVIATIONS } from "../../util/date-util";
import { carriedOverLabel, endTimeLabel, listingDayMs, spanLabel, spansDays, type DayEvent } from "./event-days";

const MAX_EVENTS = 50;
/** Space inside the selection outline, around a row's content. */
const ROW_INSET = 8;
const ROW_GAP = 4;
/** The time column, and the gap on each side of the accent bar after it. */
const TIME_COLUMN = 62;
const BAR_GAP = 8;
const BAR_WIDTH = 2;
/** The header (today's date) and the gap under it. */
const HEADER_GAP = 10;
/** A day's label, the rule after it, and the gaps around them. */
const DAY_LABEL_GAP = 6;
const DAY_TOP_GAP = 6;
const DAY_BOTTOM_GAP = 4;
/** The message shown in place of the list (no permission, nothing to show). */
const MESSAGE_INDENT = 16;
const MESSAGE_OFFSET_Y = 64;
const DETAIL_LINE_GAP = 6;
const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;

const HEADER_VALUE = 230;
const CLOCK_VALUE = 130;
const DAY_VALUE = 160;
const RULE_VALUE = 40;
const TITLE_VALUE = 235;
const PAST_TITLE_VALUE = 120;
const TIME_VALUE = 200;
const END_VALUE = 120;
const DETAIL_VALUE = 150;
const BAR_VALUE = 90;
const NOW_BAR_VALUE = 255;
const SELECTED_OUTLINE = 200;
const MESSAGE_VALUE = 190;
const HINT_VALUE = 110;

type EventRow = {
  event: CalendarEvent;
  /** The day label above this row ("Today", "Tomorrow", "Mon 15 Dec"), or null when it shares the prior day. */
  dayHeader: string | null;
  /** The time column: start (or "All day"), and the end under it. */
  time: string;
  end: string;
  /** The line under the title: the span of a multi-day event and the place. */
  detail: string;
  /** Happening now, or over already (today's earlier events). */
  now: boolean;
  past: boolean;
  height: number;
};

/**
 * The Calendar app: today's date, then the upcoming events by day, each with its time,
 * a bar (bright while it is on) and its title and place. A tap opens an event's details.
 * Without calendar permission it asks for it on the phone.
 */
export class CalendarLayer implements Layer {
  private selectedIndex = 0;
  /** The event whose details are open, or null for the list. */
  private detail: CalendarEvent | null = null;

  constructor(private readonly requestPermission: () => void) {}

  paint(ctx: LayerContext): GrayImage {
    const font = getDefaultSmallFont();
    const viewport = ctx.stack.getBaseSize();
    const { width, height, padding } = viewport;
    const image = new GrayImage(width, height, 0);
    const left = padding.left + ROW_INSET;

    if (!hasCalendarPermission()) {
      image.drawText(font, left, padding.top, "Calendar", HEADER_VALUE);
      this.paintPermissionPrompt(image, font, viewport);
      return image;
    }
    if (this.detail) {
      this.paintDetail(image, this.detail, viewport);
      return image;
    }

    const events = readUpcomingEvents(MAX_EVENTS);
    if (!events.length) {
      this.paintHeader(image, viewport, 0);
      const state = getCalendarReadState();
      image.drawText(font, left + MESSAGE_INDENT, padding.top + MESSAGE_OFFSET_Y, state === "loading" ? "Loading calendar..."
        : state === "error" ? "Calendar unavailable. Try again shortly." : "No upcoming events.", MESSAGE_VALUE);
      return image;
    }

    const rows = buildEventRows(events);
    this.selectedIndex = clamp(this.selectedIndex, 0, rows.length - 1);
    // The header scrolls away with the list, which runs to the window's edges.
    const headerHeight = lineStep(getDefaultMediumFont()) + HEADER_GAP;
    const scrollY = scrollForSelected(rows, this.selectedIndex, height - padding.top - headerHeight, padding.bottom);
    this.paintHeader(image, viewport, scrollY);
    const rowWidth = width - padding.left - padding.right;
    let cursorY = padding.top + headerHeight - scrollY;
    for (let index = 0; index < rows.length && cursorY < height; index++) {
      const row = rows[index]!;
      if (cursorY + row.height > 0) drawEventRow(image, row, padding.left, cursorY, rowWidth, index === this.selectedIndex);
      cursorY += row.height + ROW_GAP;
    }
    return image;
  }

  handleInput(event: InputEvent): void {
    if (!hasCalendarPermission()) {
      // Any tap on the prompt re-triggers the phone-side permission request.
      if (event.type === "click") this.requestPermission();
      return;
    }
    if (this.detail) {
      if (event.type === "click" || event.type === "double-click") this.detail = null;
      return;
    }
    const events = readUpcomingEvents(MAX_EVENTS);
    if (!events.length) return;
    if (event.type === "scroll-up") {
      this.selectedIndex = Math.max(0, this.selectedIndex - 1);
    } else if (event.type === "scroll-down") {
      this.selectedIndex = Math.min(events.length - 1, this.selectedIndex + 1);
    } else if (event.type === "click") {
      this.detail = events[clamp(this.selectedIndex, 0, events.length - 1)] ?? null;
    }
  }

  /** Whether a back gesture is for this screen (closing the details) rather than leaving the app. */
  handlesBack(): boolean {
    return this.detail !== null;
  }

  /** Today's date on the left, the time on the right. */
  private paintHeader(image: GrayImage, viewport: Viewport, scrollY: number): void {
    const medium = getDefaultMediumFont();
    const small = getDefaultSmallFont();
    const { width, padding } = viewport;
    const y = padding.top - scrollY;
    if (y + medium.lineHeight <= 0) return;
    const now = new Date();
    image.drawText(medium, padding.left + ROW_INSET, y, fullDateLabel(now.getTime()), HEADER_VALUE);
    const clock = formatEventTime(now.getTime());
    image.drawText(small, width - padding.right - ROW_INSET - small.measureText(clock), y + medium.lineHeight - small.lineHeight, clock, CLOCK_VALUE);
  }

  private paintDetail(image: GrayImage, event: CalendarEvent, viewport: Viewport): void {
    const medium = getDefaultMediumFont();
    const small = getDefaultSmallFont();
    const { width, height, padding } = viewport;
    const x = padding.left + ROW_INSET;
    const textWidth = width - padding.left - padding.right - 2 * ROW_INSET;
    let y = padding.top;
    const bottom = height - padding.bottom - small.lineHeight;
    const lines = (font: UiFont, text: string, value: number) => {
      for (const line of wrapText(font, text, textWidth)) {
        if (y + font.lineHeight > bottom) return;
        image.drawText(font, x, y, line, value);
        y += lineStep(font);
      }
      y += DETAIL_LINE_GAP;
    };
    lines(medium, event.title || "(untitled)", TITLE_VALUE);
    lines(small, detailWhen(event), TIME_VALUE);
    if (event.location) lines(small, event.location, DETAIL_VALUE);
    if (event.calendarName) lines(small, event.calendarName, END_VALUE);
    image.drawText(small, x, bottom, `${GESTURE_CLICK} back`, HINT_VALUE);
  }

  private paintPermissionPrompt(image: GrayImage, font: UiFont, viewport: Viewport): void {
    const { width, height, padding } = viewport;
    const message = "Grant calendar permission on your phone to see your events on the glasses.";
    const indent = ROW_INSET + MESSAGE_INDENT;
    const x = padding.left + indent;
    const lines = wrapText(font, message, width - padding.left - padding.right - 2 * indent);
    // The hint rests on the bottom padding; the message keeps to the lines that fit above it.
    const hintY = height - padding.bottom - font.lineHeight;
    const top = padding.top + MESSAGE_OFFSET_Y;
    const maxLines = Math.max(1, Math.floor((hintY - top) / lineStep(font)));
    for (let index = 0; index < Math.min(lines.length, maxLines); index++) {
      image.drawText(font, x, top + index * lineStep(font), lines[index]!, MESSAGE_VALUE);
    }
    image.drawText(font, x, hintY, `${GESTURE_CLICK} request`, HINT_VALUE);
  }
}

function dayHeaderHeight(): number {
  return DAY_TOP_GAP + getDefaultSmallFont().lineHeight + DAY_BOTTOM_GAP;
}

function buildEventRows(events: CalendarEvent[]): EventRow[] {
  const small = getDefaultSmallFont();
  const medium = getDefaultMediumFont();
  const rows: EventRow[] = [];
  let previousDayKey = "";
  const nowMs = Date.now();
  for (const event of events) {
    // An event still going since an earlier day is listed under today, not its first day.
    const listedMs = listingDayMs(event, nowMs);
    const dayKey = dayKeyOf(listedMs);
    const dayHeader = dayKey === previousDayKey ? null : dayHeaderLabel(listedMs);
    previousDayKey = dayKey;
    const carried = event.allDay ? null : carriedOverLabel(event, nowMs, formatEventTime);
    const time = event.allDay ? "All day" : carried ?? formatEventTime(event.startMs);
    const end = event.allDay || carried ? "" : endTimeLabel(event, event.startMs, formatEventTime);
    const detail = [spansDays(event) ? spanLabel(event) : "", event.location].filter(Boolean).join(" · ");
    const textHeight = lineStep(medium) + (detail ? lineStep(small) : 0);
    const timeHeight = lineStep(small) * (end ? 2 : 1);
    rows.push({
      event, dayHeader, time, end, detail,
      now: event.startMs <= nowMs && nowMs < event.endMs,
      past: event.endMs <= nowMs,
      height: (dayHeader ? dayHeaderHeight() : 0) + 2 * ROW_INSET + Math.max(textHeight, timeHeight),
    });
  }
  return rows;
}

/** One row: its day label (with a rule) when it starts a day, then time | bar | title and detail. */
function drawEventRow(image: GrayImage, row: EventRow, x: number, y: number, width: number, selected: boolean): void {
  const small = getDefaultSmallFont();
  const medium = getDefaultMediumFont();
  let top = y;
  if (row.dayHeader) {
    const labelY = top + DAY_TOP_GAP;
    image.drawText(small, x + ROW_INSET, labelY, row.dayHeader, DAY_VALUE);
    const ruleX = x + ROW_INSET + small.measureText(row.dayHeader) + DAY_LABEL_GAP;
    const ruleY = labelY + Math.floor(small.lineHeight / 2);
    if (ruleX < x + width - ROW_INSET) image.fillRect(ruleX, ruleY, x + width - ROW_INSET - ruleX, 1, RULE_VALUE);
    top += dayHeaderHeight();
  }
  const bodyHeight = y + row.height - top;
  if (selected) image.drawRoundedRect(x, top, width, bodyHeight, SELECTED_OUTLINE, 6);
  const innerTop = top + ROW_INSET;
  image.drawText(small, x + ROW_INSET, innerTop, truncateText(small, row.time, TIME_COLUMN), TIME_VALUE);
  if (row.end) image.drawText(small, x + ROW_INSET, innerTop + lineStep(small), truncateText(small, row.end, TIME_COLUMN), END_VALUE);
  const barX = x + ROW_INSET + TIME_COLUMN + BAR_GAP;
  image.fillRect(barX, innerTop, BAR_WIDTH, bodyHeight - 2 * ROW_INSET, row.now ? NOW_BAR_VALUE : BAR_VALUE);
  const textX = barX + BAR_WIDTH + BAR_GAP;
  const textWidth = x + width - ROW_INSET - textX;
  image.drawText(medium, textX, innerTop, truncateText(medium, row.event.title || "(untitled)", textWidth), row.past ? PAST_TITLE_VALUE : TITLE_VALUE);
  if (row.detail) image.drawText(small, textX, innerTop + lineStep(medium), truncateText(small, row.detail, textWidth), DETAIL_VALUE);
}

/**
 * The scroll offset that centers the selected row in `viewportHeight` (the room below the
 * header), within the ends of what scrolls there: the rows, then `padBottom` after them.
 */
function scrollForSelected(rows: EventRow[], selectedIndex: number, viewportHeight: number, padBottom: number): number {
  let selectedTop = 0;
  for (let index = 0; index < selectedIndex; index++) {
    selectedTop += rows[index]!.height + ROW_GAP;
  }
  const selectedBottom = selectedTop + rows[selectedIndex]!.height;
  const contentHeight = rows.reduce((sum, row) => sum + row.height + ROW_GAP, -ROW_GAP) + padBottom;
  const maxScroll = Math.max(0, contentHeight - viewportHeight);
  const centered = selectedTop - Math.max(0, (viewportHeight - (selectedBottom - selectedTop)) / 2);
  return clamp(centered | 0, 0, maxScroll);
}

/** "Friday 12 December". */
function fullDateLabel(timestampMs: number): string {
  const date = new Date(timestampMs);
  return date.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" }).replace(",", "");
}

/** "Fri 12 Dec, 09:00 – 10:00 (1 h)", "All day", or a multi-day span. */
function detailWhen(event: CalendarEvent): string {
  const day = (ms: number) => {
    const date = new Date(ms);
    return `${WEEKDAY_ABBREVIATIONS[date.getDay()]} ${date.getDate()} ${MONTH_ABBREVIATIONS[date.getMonth()]}`;
  };
  if (spansDays(event)) return event.allDay ? spanLabel(event) : `${day(event.startMs)} ${formatEventTime(event.startMs)} – ${day(event.endMs)} ${formatEventTime(event.endMs)}`;
  if (event.allDay) return `${day(event.startMs)}, all day`;
  const minutes = Math.round((event.endMs - event.startMs) / MS_PER_MINUTE);
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  const rest = minutes % MINUTES_PER_HOUR;
  const length = hours ? `${hours} h${rest ? ` ${rest} min` : ""}` : `${minutes} min`;
  return `${day(event.startMs)}, ${formatEventTime(event.startMs)} – ${formatEventTime(event.endMs)} (${length})`;
}

function dayKeyOf(timestampMs: number): string {
  const date = new Date(timestampMs);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

export function dayHeaderLabel(timestampMs: number): string {
  const date = new Date(timestampMs);
  const now = new Date();
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDelta = Math.round((midnight(date) - midnight(now)) / (24 * 60 * 60 * 1000));
  const base = `${WEEKDAY_ABBREVIATIONS[date.getDay()]} ${date.getDate()} ${MONTH_ABBREVIATIONS[date.getMonth()]}`;
  if (dayDelta === 0) return `Today  ${base}`;
  if (dayDelta === 1) return `Tomorrow  ${base}`;
  return base;
}

export function formatEventTime(timestampMs: number): string {
  return formatHourMinute(new Date(timestampMs), timeFormatSetting.get() === "12h");
}

/**
 * The label before an event's title in a list: "All day", its start time, or
 * for a timed event carried over from an earlier day, when it ends ("Until 02:00").
 */
export function eventTimeLabel(event: DayEvent, nowMs: number): string {
  if (event.allDay) return "All day";
  return carriedOverLabel(event, nowMs, formatEventTime) ?? formatEventTime(event.startMs);
}
