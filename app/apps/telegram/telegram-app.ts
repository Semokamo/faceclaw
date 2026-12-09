import { knownFolders } from "@nativescript/core";
import { GrayImage, type UiFont } from "../../graphics/image";
import { containsRtl, isRtlParagraph } from "../../graphics/rtl-text";
import { truncateText, wrapText } from "../../graphics/textwrap";
import { getDefaultLargeFont, getDefaultMediumFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { isIndexDoubleTap } from "../../ui/band-gesture";
import { EditTextSettingLayer, onAnySettingChanged, textSettingMenuItem, type ConfigSettingString } from "../../ui/dashboard-settings";
import { type InputEvent } from "../../ui/gestures";
import { type Layer, type LayerContext } from "../../ui/layers";
import { MenuLayer, type MenuItem } from "../../ui/menu";
import { Menu } from "../../ui/menu-core";
import { lineStep } from "../../ui/metrics";
import { createInProcessWindow, type InProcessAppOptions, type InProcessWindow } from "../../ui/shell/in-process-window";
import { shell } from "../../ui/shell/shell";
import { WINDOW_MENU_LAYOUT } from "../../ui/window-menu";
import { FACECLAW_VERSION } from "../../version";
import { ChatView } from "./chat-view";
import { TelegramClient, type TelegramAuthState, type TelegramChat, type TelegramChatKind, type TelegramMessage } from "./telegram-client";
import { nativeTdJson } from "./telegram-native";
import {
  telegramApiHashSetting,
  telegramApiIdSetting,
  telegramCodeEntry,
  telegramPasswordEntry,
  telegramPhoneEntry,
} from "./telegram-settings";

export const TELEGRAM_WINDOW_ID = "telegram";
export const TELEGRAM_SURFACE_ID = "window:telegram";

/** Text brightness: titles and messages, names, and quieter hints. */
const TEXT_VALUE = 230;
const NAME_VALUE = 170;
const HINT_VALUE = 110;
/** A chat row: title line and last-message line, and the gap between rows. */
const CHAT_ROW_LINES = 2;
const CHAT_ROW_GAP = 4;
/** Space between the unread count and the chat title. */
const UNREAD_GAP = 8;
/** Chats left below the selection when the next page starts loading. */
const CHAT_PRELOAD_ROWS = 5;
/** Space above and below the label in a Chats / Groups / Channels row. */
const KIND_ROW_PAD = 6;
/** Vertical gap between messages in a chat. */
const MESSAGE_GAP = 4;

let sharedClient: TelegramClient | null = null;

/** The one Telegram session; it keeps running after the window closes so chats stay current. */
export function telegramClient(): TelegramClient {
  if (sharedClient) return sharedClient;
  const client = new TelegramClient({
    tdjson: nativeTdJson(),
    apiId: () => telegramApiIdSetting.get(),
    apiHash: () => telegramApiHashSetting.get(),
    dataDirectory: () => `${knownFolders.documents().path}/telegram`,
    setInterval: (handler, ms) => setInterval(handler, ms),
    clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
    deviceModel: "Even G2 (Faceclaw)",
    applicationVersion: FACECLAW_VERSION,
  });
  // A one-shot entry typed on the phone goes to Telegram, then is cleared.
  const consume = (entry: ConfigSettingString, submit: (value: string) => void): void => {
    const value = entry.get();
    if (!value) return;
    entry.set("");
    submit(value);
  };
  onAnySettingChanged(() => {
    consume(telegramPhoneEntry, (value) => client.submitPhoneNumber(value));
    consume(telegramCodeEntry, (value) => client.submitCode(value));
    consume(telegramPasswordEntry, (value) => client.submitPassword(value));
    if (client.state === "needs-keys") client.start();
  });
  sharedClient = client;
  return client;
}

/** What a tap does on each sign-in screen, and the text there. */
const SIGN_IN_TEXT: Partial<Record<TelegramAuthState, string>> = {
  unsupported: "Telegram is not in this build of the app.",
  "needs-keys": "Add your Telegram API ID and hash from my.telegram.org. Tap to type them on the phone.",
  starting: "Connecting to Telegram...",
  "needs-phone": "Tap to type your phone number on the phone.",
  "needs-code": "Telegram sent you a login code. Tap to type it on the phone.",
  "needs-password": "Tap to type your two-step password on the phone.",
  closed: "Signed out.",
  error: "Telegram stopped. Tap to try again.",
};

/** The first page: which list to open. */
const KIND_ROWS: ReadonlyArray<{ kind: TelegramChatKind; label: string }> = [
  { kind: "chat", label: "Chats" },
  { kind: "group", label: "Groups" },
  { kind: "channel", label: "Channels" },
];

class TelegramLayer implements Layer {
  private view: "kinds" | "chats" | "chat" = "kinds";
  private kind: TelegramChatKind = "chat";
  private readonly kinds = new Menu<{ kind: TelegramChatKind; label: string }>({
    items: KIND_ROWS,
    wrap: false,
    rowGap: CHAT_ROW_GAP,
    highlight: { radius: 6 },
    getHeight: () => lineStep(getDefaultMediumFont()) + KIND_ROW_PAD * 2 + CHAT_ROW_GAP,
    draw: ({ image, item, x, y, width }) => this.drawKindRow(image, item.kind, item.label, x, y, width),
    onSelect: (row) => {
      this.kind = row.kind;
      this.view = "chats";
      this.list.setItems(this.client.chatList(row.kind) as TelegramChat[], 0);
    },
  });
  private readonly chatView: ChatView;
  /** The message the next text answers (chosen with Reply). */
  private replyTo: TelegramMessage | null = null;
  /** The chat area's width at the last paint, for the options menu. */
  private chatWidth = 0;
  private sendError = "";
  private readonly list = new Menu<TelegramChat>({
    wrap: false,
    rowGap: CHAT_ROW_GAP,
    highlight: { radius: 6 },
    getHeight: () => CHAT_ROW_LINES * lineStep(getDefaultMediumFont()) + CHAT_ROW_GAP,
    draw: ({ image, item, x, y, width }) => this.drawChatRow(image, item, x, y, width),
    onSelect: (chat) => this.openChat(chat),
  });

  constructor(private readonly client: TelegramClient) {
    this.chatView = new ChatView(client);
  }

  /** Text from voice input or handwriting: a message in the open chat (a reply, after Reply). */
  receiveText(text: string): void {
    if (this.view !== "chat") return;
    this.sendError = "";
    const replyTo = this.replyTo;
    this.replyTo = null;
    this.chatView.reset();
    this.client.sendText(text, replyTo?.id).catch((error) => {
      this.sendError = `Not sent: ${String((error as Error)?.message ?? error)}`;
    });
  }

  paint(ctx: LayerContext): GrayImage {
    const { width, height, padding } = ctx.stack.getBaseSize();
    const image = new GrayImage(width, height, 0);
    const font = getDefaultMediumFont();
    const area = { x: padding.left, y: padding.top, width: width - padding.left - padding.right, height: height - padding.top - padding.bottom };
    const state = this.client.state;
    if (state !== "ready") {
      this.view = "kinds";
      let y = area.y;
      const lines = [...wrapText(font, SIGN_IN_TEXT[state] ?? "", area.width)];
      if (this.client.error) lines.push(...wrapText(font, this.client.error, area.width));
      for (const line of lines) {
        if (y + font.lineHeight > area.y + area.height) break;
        image.drawText(font, area.x, y, line, line && this.client.error.includes(line) ? HINT_VALUE : TEXT_VALUE);
        y += lineStep(font);
      }
      return image;
    }
    if (this.view === "chat" && this.client.openChat !== null) {
      this.paintChat(image, ctx, area);
      return image;
    }
    const box = { x: area.x, y: 0, width: area.width, height, padTop: padding.top, padBottom: padding.bottom };
    if (this.view === "kinds") {
      this.kinds.paint(image, box, ctx.stack.isFocused());
      return image;
    }
    this.view = "chats";
    const chats = this.client.chatList(this.kind);
    // Load the next page of chats once the selection nears the end of what's loaded.
    if (chats.length - (this.list.selectedIndex ?? 0) <= CHAT_PRELOAD_ROWS) this.client.loadMoreChats();
    if (!chats.length) {
      image.drawText(font, area.x, area.y, this.client.chatsComplete ? "Nothing here" : "Loading chats...", HINT_VALUE);
      return image;
    }
    this.list.setItems(chats as TelegramChat[], this.list.selectedIndex ?? 0);
    this.list.paint(image, box, ctx.stack.isFocused());
    return image;
  }

  private drawKindRow(image: GrayImage, kind: TelegramChatKind, label: string, x: number, y: number, width: number): void {
    const font = getDefaultMediumFont();
    const unread = this.client.chatList(kind).reduce((sum, chat) => sum + chat.unread, 0);
    image.drawText(font, x, y + KIND_ROW_PAD, label, TEXT_VALUE);
    if (unread > 0) {
      const count = String(unread);
      image.drawText(font, x + width - font.measureText(count), y + KIND_ROW_PAD, count, NAME_VALUE);
    }
  }

  private drawChatRow(image: GrayImage, chat: TelegramChat, x: number, y: number, width: number): void {
    const font = getDefaultMediumFont();
    const unread = chat.unread > 0 ? String(chat.unread) : "";
    const unreadWidth = unread ? font.measureText(unread) + UNREAD_GAP : 0;
    drawLine(image, font, x, y, width - unreadWidth, chat.title || "(no title)", TEXT_VALUE);
    if (unread) image.drawText(font, x + width - font.measureText(unread), y, unread, TEXT_VALUE);
    const preview = chat.lastSender && chat.lastSender !== chat.title ? `${chat.lastSender}: ${chat.lastText}` : chat.lastText;
    drawLine(image, font, x, y + lineStep(font), width, preview.replace(/\s+/g, " "), HINT_VALUE);
  }

  private paintChat(image: GrayImage, ctx: LayerContext, area: { x: number; y: number; width: number; height: number }): void {
    const title = getDefaultMediumFont();
    const small = getDefaultSmallFont();
    drawLine(image, title, area.x, area.y, area.width, this.client.chatTitle(this.client.openChat!), NAME_VALUE);
    const footer = this.sendError
      || (this.replyTo ? `Replying to ${this.replyTo.outgoing ? "yourself" : this.replyTo.sender || "message"}: ${this.replyTo.text}` : "Tap: options · Double tap: write");
    const footerY = area.y + area.height - small.lineHeight;
    drawLine(image, small, area.x, footerY, area.width, footer.replace(/\s+/g, " "), HINT_VALUE);
    const top = area.y + lineStep(title) + MESSAGE_GAP;
    this.chatWidth = area.width;
    this.chatView.paint(image, { x: area.x, y: top, width: area.width, height: footerY - MESSAGE_GAP - top }, ctx.stack.isFocused());
  }

  /** Handwriting for a new message or a reply (voice when there is no band). */
  private write(replyTo: TelegramMessage | null, voice = false): void {
    this.replyTo = replyTo;
    // After the gesture finishes routing, so the dialog doesn't take it.
    setTimeout(() => {
      if (voice || !shell.startHandwritingInput()) shell.startVoiceInput();
    }, 0);
  }

  private openMessageOptions(ctx: LayerContext): void {
    const message = this.chatView.selected();
    if (!message) return;
    const items: MenuItem[] = [
      { label: "Reply", onSelect: (menu) => { menu.stack.pop(); this.write(message); } },
      { label: "Reply by voice", onSelect: (menu) => { menu.stack.pop(); this.write(message, true); } },
    ];
    if (this.chatView.selectedIsTruncated(this.chatWidth)) {
      items.push({ label: "Read full message", onSelect: (menu) => { menu.stack.pop(); menu.stack.push(new FullMessageLayer(message)); } });
    }
    ctx.stack.push(new MenuLayer(null, items, WINDOW_MENU_LAYOUT));
  }

  async handleInput(event: InputEvent, ctx: LayerContext): Promise<void> {
    const state = this.client.state;
    if (event.type === "double-click") {
      if (this.view === "chat" && isIndexDoubleTap(event)) {
        // In a chat the band's index double tap writes a message; back is the middle tap.
        this.write(null);
        return;
      }
      if (this.view === "chat") {
        this.replyTo = null;
        this.view = "chats";
        this.client.closeOpenChat();
        ctx.actions.requestRender();
      } else if (this.view === "chats" && this.client.state === "ready") {
        this.view = "kinds";
        ctx.actions.requestRender();
      } else {
        shell.yieldFocusToSidebar();
      }
      return;
    }
    if (state !== "ready") {
      if (event.type === "click") this.signInStep(ctx);
      return;
    }
    if (this.view === "chat") {
      if (event.type === "scroll-up") this.chatView.move(-1);
      else if (event.type === "scroll-down") this.chatView.move(1);
      else if (event.type === "click") this.openMessageOptions(ctx);
      ctx.actions.requestRender();
      return;
    }
    await (this.view === "kinds" ? this.kinds : this.list).handleInput(event);
    ctx.actions.requestRender();
  }

  private openChat(chat: TelegramChat): void {
    this.view = "chat";
    this.replyTo = null;
    this.chatView.reset();
    this.sendError = "";
    this.client.openChatById(chat.id).catch((error) => {
      this.sendError = String((error as Error)?.message ?? error);
    });
  }

  private signInStep(ctx: LayerContext): void {
    const edit = (setting: ConfigSettingString): void => {
      void ctx.actions.startTextSettingEdit(setting);
      ctx.stack.push(new EditTextSettingLayer(setting));
    };
    switch (this.client.state) {
      case "needs-keys":
        edit(telegramApiIdSetting.get() ? telegramApiHashSetting : telegramApiIdSetting);
        return;
      case "needs-phone":
        edit(telegramPhoneEntry);
        return;
      case "needs-code":
        edit(telegramCodeEntry);
        return;
      case "needs-password":
        edit(telegramPasswordEntry);
        return;
      case "error":
      case "closed":
        this.client.start();
        return;
      default:
        return;
    }
  }
}

/** A long message in full, scrolled line by line; back closes it. */
class FullMessageLayer implements Layer {
  private scroll = 0;

  constructor(private readonly message: TelegramMessage) {}

  paint(ctx: LayerContext): GrayImage {
    const { width, height, padding } = ctx.stack.getBaseSize();
    const image = new GrayImage(width, height, 0);
    const font = getDefaultLargeFont();
    const areaWidth = width - padding.left - padding.right;
    const lines = this.message.text.split("\n").flatMap((part) => wrapText(font, part, areaWidth));
    const visible = Math.max(1, Math.floor((height - padding.top - padding.bottom) / lineStep(font)));
    this.scroll = Math.max(0, Math.min(this.scroll, lines.length - visible));
    let y = padding.top;
    for (const line of lines.slice(this.scroll, this.scroll + visible)) {
      drawLine(image, font, padding.left, y, areaWidth, line, TEXT_VALUE);
      y += lineStep(font);
    }
    return image;
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    if (event.type === "double-click") ctx.stack.pop();
    else if (event.type === "scroll-down") this.scroll++;
    else if (event.type === "scroll-up") this.scroll = Math.max(0, this.scroll - 1);
    ctx.actions.requestRender();
  }
}

/** One line, cut to fit; a right-to-left line (Persian, Arabic) is right-aligned. */
function drawLine(image: GrayImage, font: UiFont, x: number, y: number, width: number, text: string, value: number): void {
  const line = truncateText(font, text, width);
  const lineX = containsRtl(line) && isRtlParagraph(line) ? x + Math.max(0, width - font.measureText(line)) : x;
  image.drawText(font, lineX, y, line, value);
}

function telegramMenuItems(client: TelegramClient): MenuItem[] {
  const items: MenuItem[] = [textSettingMenuItem(telegramApiIdSetting), textSettingMenuItem(telegramApiHashSetting)];
  if (client.state === "ready") {
    items.push({
      label: "Sign out",
      onSelect: (ctx) => {
        ctx.stack.pop();
        ctx.stack.push(new MenuLayer("Sign out of Telegram?", [
          { label: "Sign out", onSelect: (confirm) => { confirm.stack.pop(); client.logOut(); } },
          { label: "Cancel", onSelect: (confirm) => confirm.stack.pop() },
        ], WINDOW_MENU_LAYOUT));
      },
    });
  }
  return items;
}

export function createTelegramAppWindow(options: InProcessAppOptions): InProcessWindow {
  const client = telegramClient();
  const layer = new TelegramLayer(client);
  const app = createInProcessWindow({
    appId: "telegram",
    windowId: TELEGRAM_WINDOW_ID,
    title: "Telegram",
    iconLetter: "Tg",
    icon: "send",
    closeable: true,
    actions: options.actions,
    menuItems: () => telegramMenuItems(client),
    receiveTextInput: (text) => layer.receiveText(text),
    baseLayer: layer,
    submitFrame: options.submitFrame,
    setSurfaceVisible: options.setSurfaceVisible,
    removeSurface: options.removeSurface,
    onClosed: () => {
      unsubscribe();
      client.closeOpenChat();
      options.onClosed();
    },
  });
  const unsubscribe = client.onChange(app.requestRender);
  client.start();
  return app;
}
