import { GrayImage, type UiFont } from "../../graphics/image";
import { containsRtl, isRtlParagraph } from "../../graphics/rtl-text";
import { truncateText, wrapText } from "../../graphics/textwrap";
import { getDefaultLargeFont, getDefaultMediumFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { formatClockDate, formatClockTime } from "../../ui/clock-format";
import { lineStep } from "../../ui/metrics";
import { type TelegramClient, type TelegramMessage, type TelegramReaction } from "./telegram-client";

export type ChatArea = { x: number; y: number; width: number; height: number };

/** A bubble is at most this share of the width: mine on the right, theirs on the left. */
const BUBBLE_WIDTH_SHARE = 0.78;
const BUBBLE_PAD_X = 8;
const BUBBLE_PAD_Y = 4;
const BUBBLE_GAP = 6;
const BUBBLE_RADIUS = 8;
/** A photo takes the bubble's whole width, centered in it, and at most this height. */
const PHOTO_MAX_HEIGHT = 160;
const PHOTO_GAP = 4;
const PHOTO_PLACEHOLDER = 60;
const PHOTO_LABEL = "Photo";
const MEDIA_TAG_PAD = 3;
const MEDIA_TAG_RADIUS = 4;

/** A message's picture for its bubble at that size: the image once loaded, else null (it starts loading). */
export type PhotoLoader = (fileId: number, width: number, height: number) => GrayImage | null;

/** Opening on the first unread loads at most this many messages back to find it. */
const UNREAD_JUMP_LIMIT = 45;
/** A scroll inside a message taller than the view moves this share of the view's height. */
const PAGE_SHARE = 0.75;
/** Gap under the sender's name, and above the time. */
const NAME_GAP = 2;
/** Older messages start loading when the selection is this close to the oldest loaded. */
const MESSAGE_PRELOAD = 5;
/**
 * Bubbles are outlined, not filled: on the glasses a fill only lowers the
 * text's contrast. Mine have the brighter outline.
 */
const THEIR_BORDER = 80;
const MY_BORDER = 150;
const SELECTED_BORDER = 255;
const TEXT_VALUE = 235;
const NAME_VALUE = 190;
const TIME_VALUE = 160;
const HINT_VALUE = 110;
/** A reply's quote: the bar beside it, its gap, and its text. */
const QUOTE_BAR_WIDTH = 2;
const QUOTE_GAP = 6;
const QUOTE_VALUE = 150;
/** Space between the last line and a time beside it, and between reactions. */
const META_GAP = 8;
/** The read ticks after my messages' time: one sent, two read. */
const TICK_WIDTH = 7;
const TICK_HEIGHT = 5;
const TICK_OVERLAP = 3;
const TICK_GAP = 4;
/** A reaction's pill: padding, and the outline (brighter when it is mine). */
const REACTION_PAD_X = 5;
const REACTION_BORDER = 90;
const MY_REACTION_BORDER = 200;
const REACTION_RADIUS = 6;
/** The day label between days ("Today", "Yesterday", "Mon 8 Dec"). */
const DAY_PAD_X = 8;
const DAY_PAD_Y = 1;
const DAY_GAP = 4;
const DAY_BORDER = 70;
const DAY_VALUE = 170;
const SECONDS_PER_DAY = 86_400;
const MS_PER_SECOND = 1000;
/** Emoji the glasses font may lack, as plain text. */
const EMOJI_FALLBACK: Record<string, string> = {
  "❤": "♥", "👍": "+1", "👎": "-1", "😂": "haha", "🔥": "fire", "😁": ":D", "😢": ":(", "😮": ":o", "🙏": "thanks", "👏": "clap", "🎉": "yay", "🤔": "hmm", "🤣": "lol", "😐": ":|", "😍": "<3", "💯": "100", "⭐": "★",
};

type Bubble = {
  message: TelegramMessage;
  name: string;
  /** The quoted message's first line, for a reply ("" when not a reply). */
  quote: string;
  lines: string[];
  truncated: boolean;
  time: string;
  /** My message's state: "sent" (one tick) or "read" (two); null for theirs. */
  ticks: "sent" | "read" | null;
  reactions: Array<{ label: string; mine: boolean }>;
  /** The time sits on the last text line (it fits there and there are no reactions). */
  timeInline: boolean;
  /** The day label above this bubble ("" when it is the same day as the one before). */
  day: string;
  /** Room for the message's photo, above its caption; null without one. */
  photo: { width: number; height: number } | null;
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
  /**
   * Where the view is: how many pixels its bottom edge sits above the newest message's
   * bottom (0 = at the end). Messages crossing the view's top or bottom edge are drawn cut.
   */
  private viewEnd = 0;
  /** The newest message when viewEnd was last right: newer ones push the content up. */
  private endId: number | null = null;
  /** False when the selection was set from outside (opening on unread) and is not yet in view. */
  private placed = true;
  /** The last painted area: scrolling needs the bubbles' sizes. */
  private lastArea: ChatArea | null = null;
  /** Laid-out bubbles by message id, while the message, width and the one before stay the same. */
  private readonly bubbles = new Map<number, { message: TelegramMessage; width: number; previousId: number | null; quote: string; bubble: Bubble }>();
  /** The newest message last painted: a newer incoming one brings the view to the bottom. */
  private newestId: number | null = null;
  /**
   * Opening a chat: start at the first message I haven't read (incoming, newer than this
   * id), once the loaded messages reach back to it; null once placed.
   */
  private unreadAfter: number | null = null;

  constructor(private readonly client: TelegramClient, private readonly loadPhoto: PhotoLoader = () => null) {}

  reset(): void {
    this.selectedId = null;
    this.viewEnd = 0;
    this.endId = null;
    this.placed = true;
    this.bubbles.clear();
    this.newestId = null;
    this.unreadAfter = null;
  }

  /** A chat just opened: start at its first unread message (`lastReadInbox` from the chat). */
  openAtUnread(lastReadInbox: number, unread: number): void {
    this.reset();
    if (unread > 0) this.unreadAfter = lastReadInbox;
  }

  /**
   * Place the view before painting: on its first unread message while opening, and at
   * the bottom whenever someone else's new message arrives (wherever I had scrolled).
   */
  private follow(messages: readonly TelegramMessage[]): void {
    const newest = messages.at(-1);
    if (!newest) return;
    if (this.unreadAfter !== null) {
      const after = this.unreadAfter;
      const first = messages.find((message) => !message.outgoing && message.id > after);
      if (first && (messages[0]!.id <= after || this.client.messagesComplete)) {
        this.selectedId = first === newest ? null : first.id;
        this.placed = false;
        this.unreadAfter = null;
      } else if (!first) {
        this.unreadAfter = null;
      } else if (messages.length >= UNREAD_JUMP_LIMIT) {
        // Many unread (or a channel never read, whose read point is 0): start at the
        // oldest of the pages loaded instead of loading on and on toward the first unread.
        this.selectedId = messages[0]!.id;
        this.placed = false;
        this.unreadAfter = null;
      } else {
        // The first unread is older than what is loaded: hold the oldest so more load.
        this.selectedId = messages[0]!.id;
        this.placed = false;
      }
    } else if (this.newestId !== null && newest.id !== this.newestId && !newest.outgoing) {
      this.selectedId = null;
    }
    this.newestId = newest.id;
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

  /**
   * Scroll toward older (-1) or newer (+1): through a message taller than the view a page
   * at a time, else to the next message, which comes fully into view.
   */
  move(delta: -1 | 1): void {
    const messages = this.client.messages();
    if (!messages.length) return;
    const selected = this.selectedIndex(messages);
    const area = this.lastArea;
    if (area) {
      const bottom = this.bottomOf(messages, selected, area.width);
      const top = bottom + this.bubbleAt(messages, selected, area.width).height;
      const page = Math.max(1, Math.floor(area.height * PAGE_SHARE));
      const pin = () => { this.selectedId = messages[selected]!.id; this.endId = messages.at(-1)!.id; };
      if (delta < 0 && top > this.viewEnd + area.height) {
        this.viewEnd = Math.min(top - area.height, this.viewEnd + page);
        pin();
        return;
      }
      if (delta > 0 && bottom < this.viewEnd) {
        this.viewEnd = Math.max(bottom, this.viewEnd - page);
        pin();
        return;
      }
    }
    const index = Math.max(0, Math.min(messages.length - 1, selected + delta));
    if (index < MESSAGE_PRELOAD) void this.client.loadOlderMessages().catch(() => {});
    if (index === selected) return;
    this.selectedId = messages[index]!.id;
    if (area) {
      this.reveal(messages, index, area, delta < 0);
      this.endId = messages.at(-1)!.id;
      // Back at the newest message, fully in view: follow new messages again.
      if (index === messages.length - 1 && this.viewEnd === 0) this.selectedId = null;
    }
    // Not painted yet: the first paint brings the selection into view.
    this.placed = area !== null;
  }

  /**
   * Bring message `index` into view. One that fits is shown whole, moving the view as
   * little as possible; a taller one shows the end it was reached from (its bottom when
   * scrolling up to it, its top when scrolling down).
   */
  private reveal(messages: readonly TelegramMessage[], index: number, area: ChatArea, fromBelow: boolean): void {
    const bottom = this.bottomOf(messages, index, area.width);
    const top = bottom + this.bubbleAt(messages, index, area.width).height;
    if (top - bottom <= area.height) {
      if (top > this.viewEnd + area.height) this.viewEnd = top - area.height;
      if (bottom < this.viewEnd) this.viewEnd = bottom;
    } else {
      this.viewEnd = fromBelow ? bottom : top - area.height;
    }
    this.viewEnd = Math.max(0, this.viewEnd);
  }

  /** Pixels from the newest message's bottom up to message `index`'s bottom. */
  private bottomOf(messages: readonly TelegramMessage[], index: number, width: number): number {
    let y = 0;
    for (let i = messages.length - 1; i > index; i--) y += this.bubbleAt(messages, i, width).height + BUBBLE_GAP;
    return y;
  }

  private bubbleAt(messages: readonly TelegramMessage[], index: number, width: number): Bubble {
    const message = messages[index]!;
    const previous = messages[index - 1] ?? null;
    const quote = message.replyToId ? quoteText(this.client.messageById(message.replyToId)) : "";
    const cached = this.bubbles.get(message.id);
    if (cached && cached.message === message && cached.width === width && cached.previousId === (previous?.id ?? null) && cached.quote === quote) {
      return cached.bubble;
    }
    const bubble = this.bubble(message, width, previous);
    if (this.bubbles.size > 2 * messages.length + MESSAGE_PRELOAD) this.bubbles.clear();
    this.bubbles.set(message.id, { message, width, previousId: previous?.id ?? null, quote, bubble });
    return bubble;
  }

  /** Whether the selected message is cut short in its bubble. */
  selectedIsTruncated(width: number): boolean {
    const message = this.selected();
    return message ? this.bubble(message, width, null).truncated : false;
  }

  paint(image: GrayImage, area: ChatArea, focused: boolean): void {
    const messages = this.client.messages();
    if (!messages.length) {
      const done = this.client.messagesComplete && !this.client.messagesLoading;
      image.drawText(getDefaultLargeFont(), area.x, area.y, done ? "No messages yet" : "Loading...", HINT_VALUE);
      if (!this.client.messagesComplete) void this.client.loadOlderMessages().catch(() => {});
      return;
    }
    this.follow(messages);
    this.lastArea = area;
    const selected = this.selectedIndex(messages);
    if (selected < MESSAGE_PRELOAD) void this.client.loadOlderMessages().catch(() => {});
    const newest = messages.at(-1)!;
    if (this.selectedId === null) {
      this.viewEnd = 0;
    } else {
      // Newer messages arrived below a view scrolled up: keep it on the same messages.
      if (this.endId !== null && newest.id !== this.endId) {
        for (let index = messages.length - 1; index >= 0 && messages[index]!.id > this.endId; index--) {
          this.viewEnd += this.bubbleAt(messages, index, area.width).height + BUBBLE_GAP;
        }
      }
      if (!this.placed) {
        this.reveal(messages, selected, area, false);
        this.placed = true;
      }
    }
    this.endId = newest.id;

    let bottom = 0;
    let oldestShown = messages.length;
    for (let index = messages.length - 1; index >= 0; index--) {
      const bubble = this.bubbleAt(messages, index, area.width);
      const top = bottom + bubble.height;
      if (bottom >= this.viewEnd + area.height) break;
      if (top > this.viewEnd) {
        const screenTop = area.y + area.height - (top - this.viewEnd);
        const isSelected = focused && index === selected;
        if (screenTop >= area.y && screenTop + bubble.height <= area.y + area.height) {
          this.drawBubble(image, bubble, area, screenTop, isSelected);
        } else {
          this.drawCut(image, bubble, area, screenTop, isSelected);
        }
        oldestShown = index;
      }
      bottom = top + BUBBLE_GAP;
    }
    // Room left above the oldest loaded message: load more to fill the view.
    if (oldestShown === 0 && !this.client.messagesComplete) void this.client.loadOlderMessages().catch(() => {});
  }

  /** A bubble crossing the view's top or bottom edge: drawn whole off-screen, then the part inside copied. */
  private drawCut(image: GrayImage, bubble: Bubble, area: ChatArea, screenTop: number, selected: boolean): void {
    const scratch = new GrayImage(area.width, bubble.height, 0);
    this.drawBubble(scratch, bubble, { x: 0, y: 0, width: area.width, height: bubble.height }, 0, selected);
    const from = Math.max(0, area.y - screenTop);
    const to = Math.min(bubble.height, area.y + area.height - screenTop);
    if (to <= from) return;
    image.bitBlt(scratch.withDrawsBaked(), area.x, screenTop + from, { sy: from, height: to - from, transparentZero: true });
  }

  private bubble(message: TelegramMessage, areaWidth: number, previous: TelegramMessage | null): Bubble {
    const body = getDefaultMediumFont();
    const small = getDefaultSmallFont();
    const inner = Math.floor(areaWidth * BUBBLE_WIDTH_SHARE) - 2 * BUBBLE_PAD_X;
    // The whole message: a long one scrolls a page at a time (see move). A photo shows as
    // itself, with its caption (if any) under it.
    const text = message.photo ? message.caption : message.text || " ";
    const lines = text ? text.split("\n").flatMap((part) => wrapText(body, part, inner)) : [];
    const photo = message.photo ? photoBox(message.photo, inner) : null;
    const truncated = false;
    // Names only where there are several people (groups); not on my own messages.
    const chat = this.client.chat(message.chatId);
    const name = !message.outgoing && chat?.kind === "group" ? truncateText(small, message.sender, inner) : "";
    const quote = message.replyToId ? truncateText(small, quoteText(this.client.messageById(message.replyToId)), inner - QUOTE_BAR_WIDTH - QUOTE_GAP) : "";
    const time = message.date ? formatClockTime(new Date(message.date * MS_PER_SECOND)) : "";
    const ticks = message.outgoing ? (chat && message.id <= chat.lastReadOutbox ? "read" : "sent") : null;
    const reactions = message.reactions.map((reaction) => ({ label: reactionLabel(small, reaction), mine: reaction.mine }));
    const metaWidth = (time ? small.measureText(time) : 0) + (ticks ? TICK_GAP + 2 * TICK_WIDTH - TICK_OVERLAP : 0);
    const reactionsWidth = reactions.reduce((sum, reaction) => sum + small.measureText(reaction.label) + 2 * REACTION_PAD_X + META_GAP, 0);
    const lastWidth = body.measureText(lines[lines.length - 1] ?? "");
    // Beside the last line only when that line reads left to right: a Persian or
    // Arabic line is right-aligned, where the time would be drawn over it.
    const lastLine = lines[lines.length - 1] ?? "";
    const rightToLeft = containsRtl(lastLine) && isRtlParagraph(lastLine);
    const timeInline = lines.length > 0 && !reactions.length && !rightToLeft && lastWidth + META_GAP + metaWidth <= inner;
    const metaRow = reactions.length ? reactionsWidth + metaWidth : timeInline ? 0 : metaWidth;
    const contentWidth = Math.max(
      photo?.width ?? 0,
      ...lines.map((line) => body.measureText(line)),
      timeInline ? lastWidth + META_GAP + metaWidth : 0,
      name ? small.measureText(name) : 0,
      quote ? small.measureText(quote) + QUOTE_BAR_WIDTH + QUOTE_GAP : 0,
      Math.min(inner, metaRow),
    );
    const day = previous && sameDay(previous.date, message.date) ? "" : dayLabel(message.date);
    const height = 2 * BUBBLE_PAD_Y
      + (day ? small.lineHeight + 2 * DAY_PAD_Y + 2 * DAY_GAP : 0)
      + (name ? small.lineHeight + NAME_GAP : 0)
      + (quote ? small.lineHeight + NAME_GAP : 0)
      + (photo ? photo.height + (lines.length ? PHOTO_GAP : 0) : 0)
      + lines.length * lineStep(body)
      + (timeInline || (!time && !reactions.length) ? 0 : small.lineHeight + 2 * NAME_GAP);
    return { message, name, quote, lines, truncated, time, ticks, reactions, timeInline, day, photo, width: Math.ceil(contentWidth) + 2 * BUBBLE_PAD_X, height };
  }

  private drawBubble(image: GrayImage, bubble: Bubble, area: ChatArea, top: number, selected: boolean): void {
    const body = getDefaultMediumFont();
    const small = getDefaultSmallFont();
    if (bubble.day) {
      // A day label, centred above the day's first message.
      const width = small.measureText(bubble.day) + 2 * DAY_PAD_X;
      const height = small.lineHeight + 2 * DAY_PAD_Y;
      const dayX = area.x + Math.round((area.width - width) / 2);
      const dayY = top + DAY_GAP;
      image.drawRoundedRect(dayX, dayY, width, height, DAY_BORDER, Math.floor(height / 2));
      image.drawText(small, dayX + DAY_PAD_X, dayY + DAY_PAD_Y, bubble.day, DAY_VALUE);
      top += height + 2 * DAY_GAP;
    }
    const boxHeight = bubble.height - (bubble.day ? small.lineHeight + 2 * DAY_PAD_Y + 2 * DAY_GAP : 0);
    const mine = bubble.message.outgoing;
    const x = mine ? area.x + area.width - bubble.width : area.x;
    image.fillRoundedRect(x, top, bubble.width, boxHeight, 0, BUBBLE_RADIUS);
    image.drawRoundedRect(x, top, bubble.width, boxHeight, selected ? SELECTED_BORDER : mine ? MY_BORDER : THEIR_BORDER, BUBBLE_RADIUS);
    if (selected) image.drawRoundedRect(x + 1, top + 1, bubble.width - 2, boxHeight - 2, SELECTED_BORDER, BUBBLE_RADIUS - 1);
    const innerX = x + BUBBLE_PAD_X;
    const innerWidth = bubble.width - 2 * BUBBLE_PAD_X;
    let y = top + BUBBLE_PAD_Y;
    if (bubble.name) {
      image.drawText(small, innerX, y, bubble.name, NAME_VALUE);
      y += small.lineHeight + NAME_GAP;
    }
    if (bubble.quote) {
      image.fillRect(innerX, y, QUOTE_BAR_WIDTH, small.lineHeight, QUOTE_VALUE);
      image.drawText(small, innerX + QUOTE_BAR_WIDTH + QUOTE_GAP, y, bubble.quote, QUOTE_VALUE);
      y += small.lineHeight + NAME_GAP;
    }
    const photo = bubble.message.photo;
    if (bubble.photo && photo) {
      const picture = this.loadPhoto(photo.fileId, bubble.photo.width, bubble.photo.height);
      if (picture) {
        image.drawImage(picture, innerX + Math.floor((bubble.photo.width - picture.width) / 2), y + Math.floor((bubble.photo.height - picture.height) / 2));
        if (photo.label) {
          // A video's thumbnail says it's a video, on a dark tag in its corner.
          const tagWidth = small.measureText(photo.label) + 2 * MEDIA_TAG_PAD;
          image.fillRoundedRect(innerX + MEDIA_TAG_PAD, y + MEDIA_TAG_PAD, tagWidth, small.lineHeight, 0, MEDIA_TAG_RADIUS);
          image.drawText(small, innerX + 2 * MEDIA_TAG_PAD, y + MEDIA_TAG_PAD, photo.label, TEXT_VALUE);
        }
      } else {
        image.drawRoundedRect(innerX, y, bubble.photo.width, bubble.photo.height, THEIR_BORDER, BUBBLE_RADIUS);
        const label = photo.label ?? PHOTO_LABEL;
        image.drawText(small, innerX + Math.floor((bubble.photo.width - small.measureText(label)) / 2), y + Math.floor((bubble.photo.height - small.lineHeight) / 2), label, QUOTE_VALUE);
      }
      y += bubble.photo.height + (bubble.lines.length ? PHOTO_GAP : 0);
    }
    for (const line of bubble.lines) {
      drawAligned(image, body, innerX, y, innerWidth, line, TEXT_VALUE);
      y += lineStep(body);
    }
    // Time (and my ticks) at the bottom right: on the last line when it fits, else under it.
    const metaY = bubble.timeInline ? y - lineStep(body) + (body.ascent - small.ascent) : y + NAME_GAP;
    let right = innerX + innerWidth;
    if (bubble.ticks) {
      right -= 2 * TICK_WIDTH - TICK_OVERLAP;
      drawTicks(image, right, metaY + small.ascent - TICK_HEIGHT, bubble.ticks === "read");
      right -= TICK_GAP;
    }
    if (bubble.time) image.drawText(small, right - small.measureText(bubble.time), metaY, bubble.time, TIME_VALUE);
    let reactionX = innerX;
    for (const reaction of bubble.reactions) {
      const width = small.measureText(reaction.label) + 2 * REACTION_PAD_X;
      image.drawRoundedRect(reactionX, metaY - 1, width, small.lineHeight + 2, reaction.mine ? MY_REACTION_BORDER : REACTION_BORDER, REACTION_RADIUS);
      image.drawText(small, reactionX + REACTION_PAD_X, metaY, reaction.label, TEXT_VALUE);
      reactionX += width + META_GAP;
    }
  }
}

/** One tick ("sent") or two ("read"), drawn: the font may not have ✓. */
function drawTicks(image: GrayImage, x: number, y: number, read: boolean): void {
  const tick = (left: number): void => {
    image.drawLine(left, y + TICK_HEIGHT - 2, left + 2, y + TICK_HEIGHT, TIME_VALUE);
    image.drawLine(left + 2, y + TICK_HEIGHT, left + TICK_WIDTH, y, TIME_VALUE);
  };
  if (read) tick(x);
  tick(x + TICK_WIDTH - TICK_OVERLAP);
}

/** An emoji as drawn: itself when the font has it, else a short word. */
export function reactionText(font: UiFont, raw: string): string {
  const emoji = raw.replace(/\uFE0F/g, "");
  const drawable = Array.from(emoji).every((char) => font.hasGlyph(char.codePointAt(0)!));
  return drawable ? emoji : EMOJI_FALLBACK[emoji] ?? "•";
}

/** A reaction as drawn, with its count past one. */
function reactionLabel(font: UiFont, reaction: TelegramReaction): string {
  const label = reactionText(font, reaction.emoji);
  return reaction.count > 1 ? `${label} ${reaction.count}` : label;
}

function sameDay(a: number, b: number): boolean {
  return new Date(a * MS_PER_SECOND).toDateString() === new Date(b * MS_PER_SECOND).toDateString();
}

/** "Today", "Yesterday", else the date. */
function dayLabel(date: number): string {
  if (!date) return "";
  const now = Date.now() / MS_PER_SECOND;
  if (sameDay(date, now)) return "Today";
  if (sameDay(date, now - SECONDS_PER_DAY)) return "Yesterday";
  return formatClockDate(new Date(date * MS_PER_SECOND));
}

/** A right-to-left line (Persian, Arabic) is right-aligned in its box. */
function drawAligned(image: GrayImage, font: UiFont, x: number, y: number, width: number, text: string, value: number): void {
  const lineX = containsRtl(text) && isRtlParagraph(text) ? x + Math.max(0, width - font.measureText(text)) : x;
  image.drawText(font, lineX, y, text, value);
}

/** What a reply quotes: who wrote it and its start. */
function quoteText(message: TelegramMessage | null): string {
  if (!message) return "…";
  const text = message.text.replace(/\s+/g, " ");
  return message.outgoing ? text : message.sender ? `${message.sender}: ${text}` : text;
}

/** The box a photo takes in a bubble: its shape, fitted to the text width and PHOTO_MAX_HEIGHT. */
function photoBox(photo: { width: number; height: number }, maxWidth: number): { width: number; height: number } {
  // The whole width; the picture (fitted inside) is centered in it. A tall one is capped,
  // so a picture never costs more than a few lines' worth of drawing.
  if (photo.width <= 0 || photo.height <= 0) return { width: maxWidth, height: PHOTO_PLACEHOLDER };
  return { width: maxWidth, height: Math.max(1, Math.min(PHOTO_MAX_HEIGHT, Math.floor(maxWidth * photo.height / photo.width))) };
}
