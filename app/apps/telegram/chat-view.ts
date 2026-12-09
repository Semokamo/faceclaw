import { type GrayImage, type UiFont } from "../../graphics/image";
import { containsRtl, isRtlParagraph } from "../../graphics/rtl-text";
import { truncateText, wrapText } from "../../graphics/textwrap";
import { getDefaultLargeFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { formatClockTime } from "../../ui/clock-format";
import { lineStep } from "../../ui/metrics";
import { type TelegramClient, type TelegramMessage } from "./telegram-client";

export type ChatArea = { x: number; y: number; width: number; height: number };

/** A bubble is at most this share of the width: mine on the right, theirs on the left. */
const BUBBLE_WIDTH_SHARE = 0.78;
const BUBBLE_PAD_X = 8;
const BUBBLE_PAD_Y = 4;
const BUBBLE_GAP = 6;
const BUBBLE_RADIUS = 8;
/** Lines of a message shown in its bubble; the rest is under "Read full message". */
export const MAX_BUBBLE_LINES = 6;
/** Gap under the sender's name, and above the time. */
const NAME_GAP = 2;
/** Older messages start loading when the selection is this close to the oldest loaded. */
const MESSAGE_PRELOAD = 5;
const THEIR_FILL = 18;
const MY_FILL = 55;
const BORDER_VALUE = 90;
const SELECTED_BORDER = 255;
const TEXT_VALUE = 235;
const NAME_VALUE = 170;
const TIME_VALUE = 110;
const HINT_VALUE = 110;

type Bubble = {
  message: TelegramMessage;
  name: string;
  lines: string[];
  truncated: boolean;
  time: string;
  width: number;
  height: number;
};

/**
 * The open chat as bubbles, newest at the bottom. One message is selected at a
 * time: scrolling moves the selection message by message and the view follows
 * it; new messages are followed while the newest is selected.
 */
export class ChatView {
  /** The selected message, or null for the newest. */
  private selectedId: number | null = null;
  /** The message at the bottom of the view. */
  private bottomId: number | null = null;

  constructor(private readonly client: TelegramClient) {}

  reset(): void {
    this.selectedId = null;
    this.bottomId = null;
  }

  private selectedIndex(messages: readonly TelegramMessage[]): number {
    if (this.selectedId === null) return messages.length - 1;
    const index = messages.findIndex((message) => message.id === this.selectedId);
    return index >= 0 ? index : messages.length - 1;
  }

  selected(): TelegramMessage | null {
    const messages = this.client.messages();
    return messages[this.selectedIndex(messages)] ?? null;
  }

  /** Select the next older (-1) or newer (+1) message. */
  move(delta: -1 | 1): void {
    const messages = this.client.messages();
    if (!messages.length) return;
    const index = Math.max(0, Math.min(messages.length - 1, this.selectedIndex(messages) + delta));
    this.selectedId = index === messages.length - 1 ? null : messages[index]!.id;
    if (index < MESSAGE_PRELOAD) void this.client.loadOlderMessages().catch(() => {});
  }

  /** Whether the selected message is cut short in its bubble. */
  selectedIsTruncated(width: number): boolean {
    const message = this.selected();
    return message ? this.bubble(message, width).truncated : false;
  }

  paint(image: GrayImage, area: ChatArea, focused: boolean): void {
    const messages = this.client.messages();
    if (!messages.length) {
      const done = this.client.messagesComplete && !this.client.messagesLoading;
      image.drawText(getDefaultLargeFont(), area.x, area.y, done ? "No messages yet" : "Loading...", HINT_VALUE);
      if (!this.client.messagesComplete) void this.client.loadOlderMessages().catch(() => {});
      return;
    }
    const selected = this.selectedIndex(messages);
    if (selected < MESSAGE_PRELOAD) void this.client.loadOlderMessages().catch(() => {});
    const bubbles = new Map<number, Bubble>();
    const bubbleAt = (index: number): Bubble => {
      let bubble = bubbles.get(index);
      if (!bubble) {
        bubble = this.bubble(messages[index]!, area.width);
        bubbles.set(index, bubble);
      }
      return bubble;
    };
    // Which messages fit above (and including) `bottom`.
    const fitUpFrom = (bottom: number): number[] => {
      const shown: number[] = [];
      let used = 0;
      for (let index = bottom; index >= 0; index--) {
        const height = bubbleAt(index).height + (shown.length ? BUBBLE_GAP : 0);
        if (used + height > area.height && shown.length) break;
        shown.push(index);
        used += height;
      }
      return shown;
    };
    let bottom = this.selectedId === null ? messages.length - 1 : messages.findIndex((message) => message.id === this.bottomId);
    if (bottom < 0) bottom = messages.length - 1;
    if (selected > bottom) bottom = selected;
    let shown = fitUpFrom(bottom);
    if (selected < shown[shown.length - 1]!) {
      // The selection went above the view: it becomes the top message.
      let used = 0;
      bottom = selected;
      for (let index = selected; index < messages.length; index++) {
        const height = bubbleAt(index).height + (index > selected ? BUBBLE_GAP : 0);
        if (used + height > area.height && index > selected) break;
        used += height;
        bottom = index;
      }
      shown = fitUpFrom(bottom);
    }
    this.bottomId = messages[bottom]!.id;

    let y = area.y + area.height;
    for (const index of shown) {
      const bubble = bubbleAt(index);
      y -= bubble.height;
      this.drawBubble(image, bubble, area, y, focused && index === selected);
      y -= BUBBLE_GAP;
    }
  }

  private bubble(message: TelegramMessage, areaWidth: number): Bubble {
    const body = getDefaultLargeFont();
    const small = getDefaultSmallFont();
    const inner = Math.floor(areaWidth * BUBBLE_WIDTH_SHARE) - 2 * BUBBLE_PAD_X;
    const all = (message.text || " ").split("\n").flatMap((part) => wrapText(body, part, inner));
    const truncated = all.length > MAX_BUBBLE_LINES;
    const lines = all.slice(0, MAX_BUBBLE_LINES);
    if (truncated) lines[lines.length - 1] = truncateText(body, `${lines[lines.length - 1]}…`, inner);
    // Names only where there are several people (groups); not on my own messages.
    const chat = this.client.chat(message.chatId);
    const name = !message.outgoing && chat?.kind === "group" ? truncateText(small, message.sender, inner) : "";
    const time = message.date ? formatClockTime(new Date(message.date * 1000)) : "";
    const contentWidth = Math.max(
      ...lines.map((line) => body.measureText(line)),
      name ? small.measureText(name) : 0,
      time ? small.measureText(time) : 0,
    );
    const height = 2 * BUBBLE_PAD_Y
      + (name ? small.lineHeight + NAME_GAP : 0)
      + lines.length * lineStep(body)
      + (time ? small.lineHeight + NAME_GAP : 0);
    return { message, name, lines, truncated, time, width: Math.ceil(contentWidth) + 2 * BUBBLE_PAD_X, height };
  }

  private drawBubble(image: GrayImage, bubble: Bubble, area: ChatArea, top: number, selected: boolean): void {
    const body = getDefaultLargeFont();
    const small = getDefaultSmallFont();
    const mine = bubble.message.outgoing;
    const x = mine ? area.x + area.width - bubble.width : area.x;
    image.fillRoundedRect(x, top, bubble.width, bubble.height, mine ? MY_FILL : THEIR_FILL, BUBBLE_RADIUS);
    image.drawRoundedRect(x, top, bubble.width, bubble.height, selected ? SELECTED_BORDER : BORDER_VALUE, BUBBLE_RADIUS);
    if (selected) image.drawRoundedRect(x + 1, top + 1, bubble.width - 2, bubble.height - 2, SELECTED_BORDER, BUBBLE_RADIUS - 1);
    const innerX = x + BUBBLE_PAD_X;
    const innerWidth = bubble.width - 2 * BUBBLE_PAD_X;
    let y = top + BUBBLE_PAD_Y;
    if (bubble.name) {
      image.drawText(small, innerX, y, bubble.name, NAME_VALUE);
      y += small.lineHeight + NAME_GAP;
    }
    for (const line of bubble.lines) {
      drawAligned(image, body, innerX, y, innerWidth, line, TEXT_VALUE);
      y += lineStep(body);
    }
    if (bubble.time) {
      y += NAME_GAP;
      image.drawText(small, innerX + innerWidth - small.measureText(bubble.time), y, bubble.time, TIME_VALUE);
    }
  }
}

/** A right-to-left line (Persian, Arabic) is right-aligned in its box. */
function drawAligned(image: GrayImage, font: UiFont, x: number, y: number, width: number, text: string, value: number): void {
  const lineX = containsRtl(text) && isRtlParagraph(text) ? x + Math.max(0, width - font.measureText(text)) : x;
  image.drawText(font, lineX, y, text, value);
}
