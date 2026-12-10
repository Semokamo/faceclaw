import { type GrayImage } from "../../graphics/image";
import { containsRtl, isRtlParagraph } from "../../graphics/rtl-text";
import { truncateText, wrapText } from "../../graphics/textwrap";
import { lineStep } from "../../ui/metrics";
import { glanceFont } from "../glanceboard/glance-font";
import { type GlanceWidget } from "../glanceboard/widget";
import { telegramClient } from "../telegram/telegram-app";
import { favoriteChatIds, onFavoritesChanged } from "../telegram/telegram-favorites";

const PAD = 6;
const ROW_GAP = 6;
const TITLE_VALUE = 230;
const PREVIEW_VALUE = 130;
const HINT_VALUE = 120;
const RULE_VALUE = 40;
/** The unread badge: its padding and corner radius. */
const BADGE_PAD_X = 5;
const BADGE_RADIUS = 6;
const BADGE_VALUE = 200;

/**
 * The home screen's Telegram card: the favourite chats chosen on the phone,
 * each with its unread count and last message. A tap opens Telegram on them.
 */
export class TelegramCard implements GlanceWidget {
  private unsubscribe: Array<() => void> = [];

  start(requestRender: () => void): void {
    this.stop();
    const client = telegramClient();
    this.unsubscribe = [client.onChange(requestRender), onFavoritesChanged(requestRender)];
  }

  stop(): void {
    for (const off of this.unsubscribe) off();
    this.unsubscribe = [];
  }

  paint(image: GrayImage): void {
    const client = telegramClient();
    const title = glanceFont.medium();
    const small = glanceFont.small();
    const width = image.width - 2 * PAD;
    const message = (text: string): void => {
      let y = PAD;
      for (const line of wrapText(small, text, width)) {
        image.drawText(small, PAD, y, line, HINT_VALUE);
        y += lineStep(small);
      }
    };
    if (client.state !== "ready") return message("Open Telegram to sign in.");
    const ids = favoriteChatIds();
    if (!ids.length) return message("Choose favourite chats on the phone: Settings > Telegram favourites.");
    let y = PAD;
    const rowHeight = lineStep(title) + lineStep(small);
    for (const id of ids) {
      if (y + rowHeight > image.height) break;
      const chat = client.ensureChat(id);
      let titleWidth = width;
      if (chat && chat.unread > 0) {
        const count = String(chat.unread);
        const badgeWidth = title.measureText(count) + 2 * BADGE_PAD_X;
        const badgeX = PAD + width - badgeWidth;
        image.fillRoundedRect(badgeX, y, badgeWidth, title.lineHeight, BADGE_VALUE, BADGE_RADIUS);
        image.drawText(title, badgeX + BADGE_PAD_X, y, count, 0);
        titleWidth -= badgeWidth + PAD;
      }
      drawAligned(image, title, PAD, y, titleWidth, chat?.title || "...", TITLE_VALUE);
      const preview = chat ? (chat.lastText || "").replace(/\s+/g, " ") : "";
      drawAligned(image, small, PAD, y + lineStep(title), width, preview, PREVIEW_VALUE);
      y += rowHeight + ROW_GAP;
      image.fillRect(PAD, y - Math.ceil(ROW_GAP / 2), width, 1, RULE_VALUE);
    }
  }
}

function drawAligned(image: GrayImage, font: ReturnType<typeof glanceFont.small>, x: number, y: number, width: number, text: string, value: number): void {
  const line = truncateText(font, text, width);
  const lineX = containsRtl(line) && isRtlParagraph(line) ? x + Math.max(0, width - font.measureText(line)) : x;
  image.drawText(font, lineX, y, line, value);
}
