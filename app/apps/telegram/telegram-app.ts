import { voiceControlBridge } from "../../native/voice-control";
import { setSpeechHints } from "../../native/speech-hints";
import { knownFolders } from "@nativescript/core";
import { GrayImage, type UiFont } from "../../graphics/image";
import { containsRtl, isRtlParagraph } from "../../graphics/rtl-text";
import { truncateText, wrapText } from "../../graphics/textwrap";
import { renderIcon, type IconName } from "../../graphics/icons";
import { getDefaultLargeFont, getDefaultMediumFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { isIndexDoubleTap } from "../../ui/band-gesture";
import { EditTextSettingLayer, onAnySettingChanged, textSettingMenuItem, toggleSettingMenuItem, type ConfigSettingString } from "../../ui/dashboard-settings";
import { type InputEvent } from "../../ui/gestures";
import { type Layer, type LayerContext } from "../../ui/layers";
import { MenuLayer, type MenuItem } from "../../ui/menu";
import { Menu } from "../../ui/menu-core";
import { lineStep } from "../../ui/metrics";
import { createInProcessWindow, type InProcessAppOptions, type InProcessWindow } from "../../ui/shell/in-process-window";
import { shell } from "../../ui/shell/shell";
import { WINDOW_MENU_LAYOUT } from "../../ui/window-menu";
import { FACECLAW_VERSION } from "../../version";
import { loadIconImage } from "../../native/icon-image";
import { headphonesConnected, lastPlaybackError, playAudioFile, readFileBytes, writeCacheFile, type AudioPlayback } from "../../native/audio-file-player";
import { ChatView } from "./chat-view";
import { VoicePlaybackLayer } from "./voice-playback-layer";
import { ReactionPickerLayer } from "./reaction-picker";
import { favoriteChatIds, onFavoritesChanged, takeTelegramFavoritesRequest } from "./telegram-favorites";
import { audioKind, headHex, oggOpusToCaf } from "./ogg-opus";
import { TelegramClient, type TelegramAuthState, type TelegramChat, type TelegramChatKind, type TelegramMessage } from "./telegram-client";
import { nativeTdJson } from "./telegram-native";
import {
  telegramApiHashSetting,
  telegramAnonymousSetting,
  telegramApiIdSetting,
  telegramCodeEntry,
  telegramPasswordEntry,
  telegramPhoneEntry,
} from "./telegram-settings";

/** How soon after a tap opened the message options a double tap still counts as one. */
const LATE_DOUBLE_TAP_MS = 1200;
export const TELEGRAM_WINDOW_ID = "telegram";
export const TELEGRAM_SURFACE_ID = "window:telegram";

/** Text brightness: titles and messages, names, and quieter hints. */
const TEXT_VALUE = 230;
const NAME_VALUE = 170;
const HINT_VALUE = 110;
/** Space inside a chat row, and the gap between rows. */
const CHAT_ROW_PAD = 4;
const CHAT_ROW_GAP = 4;
/** Pages of chats that load by themselves when a list opens; more after a tap on "Load more". */
const AUTO_CHAT_PAGES = 2;
/** The last row of a list that can grow: a tap loads another page. */
const LOAD_MORE_ID = -1;
const LOAD_MORE_ROW = { id: LOAD_MORE_ID, kind: "chat", title: "Load more chats", order: "0", lastText: "", lastSender: "", lastDate: 0, unread: 0 } as const;
/** The first page's cards: corner radius, border, the icon, and the space inside. */
const CARD_RADIUS = 10;
const CARD_BORDER = 120;
const KIND_ICON_SIZE = 32;
const KIND_CARD_PAD = 16;
/** Space between the unread count and the chat title. */
const UNREAD_GAP = 8;
/** Chats left below the selection when the next page starts loading. */
const CHAT_PRELOAD_ROWS = 5;
/** Space above and below the label in a Chats / Groups / Channels row. */
const KIND_ROW_PAD = 6;
/** Vertical gap between messages in a chat. */
const MESSAGE_GAP = 4;

let sharedClient: TelegramClient | null = null;
/** How long the chat list may keep changing before its names are handed to speech. */
const SPEECH_HINTS_SETTLE_MS = 10_000;

/** The one Telegram session; it keeps running after the window closes so chats stay current. */
/** The saved snapshot of chats and recent messages (TelegramClient.clearCache empties it). */
const TELEGRAM_CACHE_FILE = "telegram-snapshot.json";
/** The window redraws for Telegram changes at most this often. */
const WINDOW_REDRAW_MS = 300;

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
    readCache: () => {
      const file = knownFolders.documents().getFile(TELEGRAM_CACHE_FILE);
      return file.readTextSync() || null;
    },
    writeCache: (text) => knownFolders.documents().getFile(TELEGRAM_CACHE_FILE).writeTextSync(text),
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
  // Chat names become speech hints, so names are heard right; the list settles in bursts.
  let hintsTimer: ReturnType<typeof setTimeout> | null = null;
  client.onChange(() => {
    if (hintsTimer !== null) return;
    hintsTimer = setTimeout(() => {
      hintsTimer = null;
      setSpeechHints(client.chatList().map((chat) => chat.title));
    }, SPEECH_HINTS_SETTLE_MS);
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
const KIND_ROWS: ReadonlyArray<{ kind: TelegramChatKind; label: string; icon: IconName }> = [
  { kind: "chat", label: "Chats", icon: "message-circle" },
  { kind: "group", label: "Groups", icon: "users" },
  { kind: "channel", label: "Channels", icon: "megaphone" },
];

/** Photos kept decoded for bubbles. */
const MAX_CACHED_PHOTOS = 200;
/** Rows above and below the selected chat whose changes repaint the list (about a screenful each way). */
const SIGNATURE_ROWS = 8;
/** Ids for message arrays, so a signature notices a new array without comparing its contents. */
const arrayIds = new WeakMap<object, number>();
let nextArrayId = 0;
function arrayId(array: object): number {
  let id = arrayIds.get(array);
  if (id === undefined) arrayIds.set(array, id = ++nextArrayId);
  return id;
}

class TelegramLayer implements Layer {
  private view: "kinds" | "chats" | "favorites" | "chat" = "kinds";
  /** The list a chat was opened from, which back returns to. */
  private listView: "chats" | "favorites" = "chats";
  private kind: TelegramChatKind = "chat";
  /** Height of the page's content area at the last paint: the kinds cards share it. */
  private pageHeight = 0;
  private readonly kinds = new Menu<{ kind: TelegramChatKind; label: string; icon: IconName }>({
    items: KIND_ROWS,
    wrap: false,
    rowGap: CHAT_ROW_GAP,
    highlight: { radius: CARD_RADIUS },
    getHeight: () => Math.max(lineStep(getDefaultLargeFont()) + 2 * KIND_ROW_PAD, Math.floor(this.pageHeight / KIND_ROWS.length)),
    draw: ({ image, item, x, y, width, height }) => this.drawKindCard(image, item.label, item.icon, x, y, width, height),
    onSelect: (row) => {
      this.kind = row.kind;
      this.view = "chats";
      this.autoPages = 0;
      this.list.setItems(this.client.chatList(row.kind) as TelegramChat[], 0);
    },
  });
  /** Pages of chats loaded by themselves since this list opened (see AUTO_CHAT_PAGES). */
  private autoPages = 0;
  private readonly chatView: ChatView;
  /** The message the next text answers (chosen with Reply). */
  private replyTo: TelegramMessage | null = null;
  /** The chat area's width at the last paint, for the options menu. */
  private chatWidth = 0;
  private sendError = "";
  private voice: AudioPlayback | null = null;
  private readonly list = new Menu<TelegramChat>({
    wrap: false,
    rowGap: CHAT_ROW_GAP,
    highlight: { radius: 6 },
    getHeight: () => lineStep(getDefaultMediumFont()) + lineStep(getDefaultSmallFont()) + 2 * CHAT_ROW_PAD + CHAT_ROW_GAP,
    draw: ({ image, item, x, y, width }) => this.drawChatRow(image, item, x, y, width),
    onSelect: (chat) => {
      if (chat.id === LOAD_MORE_ID) {
        this.autoPages = 0;
        this.client.loadMoreChats();
      } else this.openChat(chat);
    },
  });

  constructor(private readonly client: TelegramClient) {
    this.chatView = new ChatView(client, (fileId, width, height) => this.photo(fileId, width, height));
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

  /** The voice dialog's recording as a voice message (a reply, after Reply by voice). */
  receiveVoiceNote(): void {
    if (this.view !== "chat") return;
    const replyTo = this.replyTo;
    this.replyTo = null;
    const note = voiceControlBridge.saveVoiceNote();
    if (!note) {
      this.sendError = "Not sent: nothing was recorded";
      return;
    }
    this.sendError = "";
    this.chatView.reset();
    this.client.sendVoiceNote(note.path, note.seconds, replyTo?.id).catch((error) => {
      this.sendError = `Not sent: ${String((error as Error)?.message ?? error)}`;
    });
  }

  paint(ctx: LayerContext): GrayImage {
    const { width, height, padding } = ctx.stack.getBaseSize();
    const image = new GrayImage(width, height, 0);
    const font = getDefaultMediumFont();
    const area = { x: padding.left, y: padding.top, width: width - padding.left - padding.right, height: height - padding.top - padding.bottom };
    const state = this.client.state;
    // Opened from the home screen's Telegram card: start on the favourites.
    if (takeTelegramFavoritesRequest()) {
      if (this.view === "chat") this.client.closeOpenChat();
      this.view = "favorites";
      this.list.setItems([], 0);
    }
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
    this.pageHeight = area.height - (KIND_ROWS.length - 1) * CHAT_ROW_GAP;
    if (this.view === "kinds") {
      this.kinds.paint(image, box, ctx.stack.isFocused());
      return image;
    }
    if (this.view === "favorites") {
      const favorites = favoriteChatIds()
        .map((id) => this.client.ensureChat(id))
        .filter((chat): chat is TelegramChat => chat !== undefined);
      if (!favorites.length) {
        const text = favoriteChatIds().length ? "Loading..." : "No favourites yet: choose them on the phone, Settings > Telegram favourites.";
        let y = area.y;
        for (const line of wrapText(getDefaultLargeFont(), text, area.width)) {
          image.drawText(getDefaultLargeFont(), area.x, y, line, HINT_VALUE);
          y += lineStep(getDefaultLargeFont());
        }
        return image;
      }
      this.list.setItems(favorites, this.list.selectedIndex ?? 0);
      this.list.paint(image, box, ctx.stack.isFocused());
      return image;
    }
    this.view = "chats";
    const chats = this.client.chatList(this.kind);
    // Pages load by themselves only near the end and only a few times (all
    // kinds share one list, so a rare kind could otherwise pull in every
    // chat); after that the last row asks first.
    const nearEnd = chats.length - (this.list.selectedIndex ?? 0) <= CHAT_PRELOAD_ROWS;
    if (nearEnd && !this.client.chatsComplete && this.autoPages < AUTO_CHAT_PAGES && !this.client.chatsLoadingNow) {
      this.autoPages++;
      this.client.loadMoreChats();
    }
    const canAsk = !this.client.chatsComplete && this.autoPages >= AUTO_CHAT_PAGES;
    if (!chats.length && !canAsk) {
      image.drawText(getDefaultLargeFont(), area.x, area.y, this.client.chatsComplete ? "Nothing here" : "Loading...", HINT_VALUE);
      return image;
    }
    const rows = canAsk ? [...chats, LOAD_MORE_ROW] : chats;
    this.list.setItems(rows as TelegramChat[], this.list.selectedIndex ?? 0);
    this.list.paint(image, box, ctx.stack.isFocused());
    return image;
  }

  /** A big card on the first page: icon and name. */
  private drawKindCard(image: GrayImage, label: string, icon: IconName, x: number, y: number, width: number, height: number): void {
    const font = getDefaultLargeFont();
    image.drawRoundedRect(x, y, width, height - CHAT_ROW_GAP, CARD_BORDER, CARD_RADIUS);
    const middle = y + Math.round((height - CHAT_ROW_GAP) / 2);
    const glyph = renderIcon(icon, KIND_ICON_SIZE);
    const left = x + KIND_CARD_PAD;
    if (glyph) image.drawImage(glyph, left, middle - Math.round(KIND_ICON_SIZE / 2));
    image.drawText(font, left + KIND_ICON_SIZE + KIND_CARD_PAD, middle - Math.round(font.lineHeight / 2), label, TEXT_VALUE);
  }

  /** A chat: its name (medium) with the unread count, and its last message. */
  private drawChatRow(image: GrayImage, chat: TelegramChat, x: number, y: number, width: number): void {
    const name = getDefaultMediumFont();
    const preview = getDefaultSmallFont();
    const top = y + CHAT_ROW_PAD;
    if (chat.id === LOAD_MORE_ID) {
      image.drawText(name, x + CHAT_ROW_PAD, top, chat.title, HINT_VALUE);
      return;
    }
    const unread = chat.unread > 0 ? String(chat.unread) : "";
    const unreadWidth = unread ? name.measureText(unread) + UNREAD_GAP : 0;
    drawLine(image, name, x + CHAT_ROW_PAD, top, width - 2 * CHAT_ROW_PAD - unreadWidth, chat.title || "(no title)", TEXT_VALUE);
    if (unread) image.drawText(name, x + width - CHAT_ROW_PAD - name.measureText(unread), top, unread, TEXT_VALUE);
    const last = chat.lastSender && chat.lastSender !== chat.title && chat.kind === "group" ? `${chat.lastSender}: ${chat.lastText}` : chat.lastText;
    drawLine(image, preview, x + CHAT_ROW_PAD, top + lineStep(name), width - 2 * CHAT_ROW_PAD, last.replace(/\s+/g, " "), HINT_VALUE);
  }

  private paintChat(image: GrayImage, ctx: LayerContext, area: { x: number; y: number; width: number; height: number }): void {
    const title = getDefaultMediumFont();
    const small = getDefaultSmallFont();
    drawLine(image, title, area.x, area.y, area.width, this.client.chatTitle(this.client.openChat!), NAME_VALUE);
    // A footer only when there is something to say: the messages get the rest of the window.
    const footer = this.sendError
      || (this.replyTo ? `Replying to ${this.replyTo.outgoing ? "yourself" : this.replyTo.sender || "message"}: ${this.replyTo.text}` : "");
    const bottom = area.y + area.height;
    const footerY = bottom - small.lineHeight;
    if (footer) drawLine(image, small, area.x, footerY, area.width, footer.replace(/\s+/g, " "), HINT_VALUE);
    const top = area.y + lineStep(title) + MESSAGE_GAP;
    this.chatWidth = area.width;
    const messagesBottom = footer ? footerY - MESSAGE_GAP : bottom;
    this.chatView.paint(image, { x: area.x, y: top, width: area.width, height: messagesBottom - top }, ctx.stack.isFocused());
  }

  /**
   * What the current screen shows, as one string: a Telegram change that leaves it the same
   * (another chat's message, typing, a chat off screen) needs no repaint. Busy groups send
   * many such updates a second, and each repaint slowed scrolling down.
   */
  viewSignature(): string {
    const client = this.client;
    const head = `${client.state}|${this.view}|${this.sendError}|${this.replyTo?.id ?? ""}`;
    const row = (chat: TelegramChat | undefined) => chat ? `${chat.id}\u0001${chat.title}\u0001${chat.unread}\u0001${chat.lastSender}\u0001${chat.lastText}` : "";
    if (this.view === "chat") {
      const chatId = client.openChat;
      const chat = chatId === null ? undefined : client.chat(chatId);
      return `${head}|${chatId}|${arrayId(client.messages())}|${client.messagesLoading}|${client.messagesComplete}|${chat?.lastReadOutbox}|${chat?.title}|${client.quotedCount}|${client.mediaRevision}`;
    }
    if (this.view === "favorites") return `${head}|${favoriteChatIds().map((id) => row(client.chat(id))).join("\u0002")}`;
    if (this.view === "chats") {
      const chats = client.chatList(this.kind);
      const selected = this.list.selectedIndex ?? 0;
      const near = chats.slice(Math.max(0, selected - SIGNATURE_ROWS), selected + SIGNATURE_ROWS + 1);
      return `${head}|${this.kind}|${chats.length}|${client.chatsComplete}|${client.chatsLoadingNow}|${near.map(row).join("\u0002")}`;
    }
    // The kinds menu shows each kind's unread total.
    return `${head}|${(["chat", "group", "channel"] as const).map((kind) => client.chatList(kind).reduce((sum, chat) => sum + chat.unread, 0)).join()}`;
  }

  /** Pictures for bubbles by file: the image, or null while it loads or when it failed. */
  private readonly photos = new Map<number, GrayImage | null>();

  private readonly decodes: Array<() => void> = [];

  /**
   * Photos decode one per turn of the event loop: a chat full of pictures arriving at once
   * would otherwise hold the gestures until all of them are done.
   */
  private decodeLater(decode: () => void): void {
    this.decodes.push(decode);
    if (this.decodes.length > 1) return;
    const next = () => {
      const job = this.decodes[0];
      if (!job) return;
      try { job(); } catch (error) { console.warn(`telegram photo decode: ${String(error)}`); }
      this.decodes.shift();
      if (this.decodes.length) setTimeout(next, 0);
    };
    setTimeout(next, 0);
  }

  /** A message's picture at its bubble's size; starts the download the first time. */
  private photo(fileId: number, width: number, height: number): GrayImage | null {
    if (this.photos.has(fileId)) return this.photos.get(fileId) ?? null;
    this.photos.set(fileId, null);
    // Many photos in a chat: keep the newest few hundred.
    if (this.photos.size > MAX_CACHED_PHOTOS) this.photos.delete(this.photos.keys().next().value!);
    this.client.downloadFile(fileId)
      .then((path) => this.decodeLater(() => {
        const image = loadIconImage(path, width, height);
        if (image && this.photos.has(fileId)) {
          this.photos.set(fileId, image);
          this.client.noteMediaLoaded();
        }
      }))
      .catch((error) => console.warn(`telegram photo ${fileId}: ${String(error)}`));
    return null;
  }

  /** Whether the open chat takes messages: not a channel (only its admins post, from Telegram itself). */
  private canWrite(): boolean {
    const chatId = this.client.openChat;
    return chatId === null || this.client.chat(chatId)?.kind !== "channel";
  }

  /** The band's double dot: a new message in the open chat. False outside a chat (the shell asks the assistant instead). */
  writeFromShortcut(): boolean {
    if (this.view !== "chat" || this.client.openChat === null || !this.canWrite()) return false;
    this.replyTo = null;
    return shell.startHandwritingInput();
  }

  /** Handwriting for a new message or a reply (voice when there is no band). */
  private write(replyTo: TelegramMessage | null, voice = false): void {
    this.replyTo = replyTo;
    // After the gesture finishes routing, so the dialog doesn't take it.
    setTimeout(() => {
      if (voice || !shell.startHandwritingInput()) shell.startVoiceInput();
    }, 0);
  }

  /** Play a voice message on the phone (headphones when connected), or stop the one playing. */
  /** A voice message is playing. */
  get playingVoice(): boolean {
    return Boolean(this.voice?.playing);
  }

  private toggleVoice(messageId: number, knownFileId: number, stack?: LayerContext["stack"], sender = ""): void {
    if (this.voice?.playing) {
      this.voice.stop();
      this.voice = null;
      return;
    }
    // Only into AirPods or other headphones: a voice message is for the wearer alone.
    if (!headphonesConnected()) {
      this.sendError = "Connect AirPods to play voice messages";
      this.client.touch();
      return;
    }
    this.sendError = "Loading voice message...";
    let fileId = knownFileId;
    this.client.freshMedia(messageId)
      .then((media) => { fileId = media.voiceFileId ?? knownFileId; }, () => {})
      .then(() => this.client.downloadFile(fileId))
      .then((path) => {
        const bytes = readFileBytes(path);
        const ended = () => { this.voice = null; this.client.touch(); };
        const kind = bytes?.length ? audioKind(bytes) : null;
        // Ogg Opus is rewrapped as CAF (iOS plays Opus in CAF, never in Ogg); M4A and MP3
        // are copied under their own extension, since iOS opens audio by its name.
        const playable = !bytes?.length || !kind ? null
          : kind === "ogg" ? oggOpusToCaf(bytes) : bytes;
        const extension = kind === "ogg" ? "caf" : kind;
        const copy = playable ? writeCacheFile(`voice-${fileId}.${extension}`, playable) : null;
        this.voice = copy ? playAudioFile(copy, ended) : null;
        const problem = !bytes ? "couldn't read the download"
          : !bytes.length ? "the download is empty"
          : !kind ? `unknown format (${headHex(bytes)})`
          : !playable ? "Ogg but not Opus"
          : !copy ? "couldn't save a copy" : `${kind}: ${lastPlaybackError()}`;
        if (!this.voice) this.voice = playAudioFile(path, ended);
        // While it plays, a card nearer the eyes shows it; Back stops it.
        if (this.voice && stack) {
          const card = new VoicePlaybackLayer(this.voice, sender, () => { this.voice = null; this.client.touch(); });
          stack.push(card);
        }
        this.sendError = this.voice ? "" : `Can't play: ${problem}; original: ${lastPlaybackError()}`;
        if (!this.voice) console.warn(`telegram voice ${fileId}: ${this.sendError}`);
      })
      .catch((error) => { this.sendError = `Voice message: ${String((error as Error)?.message ?? error)}`; })
      .finally(() => this.client.touch());
  }

  private openMessageOptions(ctx: LayerContext): void {
    const message = this.chatView.selected();
    if (!message) return;
    const canWrite = this.canWrite();
    const viewPhoto: MenuItem | null = message.photoFileId === null ? null : {
      label: "View photo",
      onSelect: (menu) => { menu.stack.pop(); menu.stack.push(new PhotoLayer(this.client, message.id, message.photoFileId!)); },
    };
    // Writing first, then (for a photo) View photo, then replies. The cursor starts on
    // View photo for a photo, else on Reply. A channel takes no writing.
    const items: MenuItem[] = canWrite ? [
      { label: "Send voice", onSelect: (menu) => { menu.stack.pop(); this.write(null, true); } },
      { label: "Handwrite", onSelect: (menu) => { menu.stack.pop(); this.write(null); } },
      ...(viewPhoto ? [viewPhoto] : []),
      { label: "Reply", onSelect: (menu) => { menu.stack.pop(); this.write(message); } },
      { label: "Reply by voice", onSelect: (menu) => { menu.stack.pop(); this.write(message, true); } },
    ] : viewPhoto ? [viewPhoto] : [];
    const replyIndex = canWrite ? 2 : 0;
    // Channels take reactions too (when the channel allows them; else Telegram says no).
    items.push({ label: "React", onSelect: (menu) => {
      menu.stack.pop();
      const mine = new Set(message.reactions.filter((r) => r.mine).map((r) => r.emoji.replace(/\uFE0F/g, "")));
      menu.stack.push(new ReactionPickerLayer(mine, (emoji) => {
        this.client.react(message.id, emoji, !mine.has(emoji)).catch((error) => {
          this.sendError = `No reaction: ${String((error as Error)?.message ?? error)}`;
          this.client.touch();
        });
      }));
    } });
    if (this.chatView.selectedIsTruncated(this.chatWidth)) {
      items.push({ label: "Read full message", onSelect: (menu) => { menu.stack.pop(); menu.stack.push(new FullMessageLayer(message)); } });
    }
    // A voice message's first option, and the one selected, is playing it.
    const playsVoice = message.voiceFileId !== null;
    if (playsVoice) {
      const fileId = message.voiceFileId!;
      items.unshift({ label: this.voice?.playing ? "Stop playing" : "Play voice message", onSelect: (menu) => { menu.stack.pop(); this.toggleVoice(message.id, fileId, menu.stack, message.outgoing ? "You" : message.sender); } });
    }
    if (!items.length) return;
    const layer = new MessageOptionsLayer(items, () => { if (canWrite) this.write(null); });
    layer.selectItem(playsVoice ? 0 : replyIndex);
    ctx.stack.push(layer);
  }

  async handleInput(event: InputEvent, ctx: LayerContext): Promise<void> {
    const state = this.client.state;
    if (event.type === "double-click") {
      if (this.view === "chat" && isIndexDoubleTap(event)) {
        // In a chat the band's index double tap writes a message (not in a channel);
        // back is the middle tap.
        if (this.canWrite()) this.write(null);
        return;
      }
      if (this.view === "chat") {
        this.replyTo = null;
        this.view = this.listView;
        this.client.closeOpenChat();
        ctx.actions.requestRender();
      } else if (this.view === "favorites") {
        // The favourites were opened from the home screen: back goes there.
        this.view = "kinds";
        if (!shell.goHome()) shell.yieldFocusToSidebar();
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

  /** Open a chat from outside the window (the assistant). */
  showChat(chat: TelegramChat): void {
    this.openChat(chat);
  }

  private openChat(chat: TelegramChat): void {
    this.listView = this.view === "favorites" ? "favorites" : "chats";
    this.view = "chat";
    this.replyTo = null;
    this.chatView.openAtUnread(chat.lastReadInbox, chat.unread);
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

/** A photo from a message, fitted to the display; back closes it. */
class PhotoLayer implements Layer {
  private image: GrayImage | null = null;
  private status = "Loading photo...";
  private requested = false;

  constructor(private readonly client: TelegramClient, private readonly messageId: number, private readonly fileId: number) {}

  paint(ctx: LayerContext): GrayImage {
    const { width, height } = ctx.stack.getBaseSize();
    if (!this.requested) {
      this.requested = true;
      this.client.freshMedia(this.messageId)
        .then((media) => media.photoFileId ?? this.fileId, () => this.fileId)
        .then((fileId) => this.client.downloadFile(fileId))
        .then((path) => {
          this.image = loadIconImage(path, width, height);
          if (!this.image) this.status = "Can't show this photo";
        })
        .catch((error) => { this.status = String((error as Error)?.message ?? error); })
        .finally(() => ctx.actions.requestRender());
    }
    const frame = new GrayImage(width, height, 0);
    if (this.image) {
      frame.drawImage(this.image, Math.round((width - this.image.width) / 2), Math.round((height - this.image.height) / 2));
    } else {
      const font = getDefaultLargeFont();
      frame.drawText(font, Math.round((width - font.measureText(this.status)) / 2), Math.round((height - font.lineHeight) / 2), this.status, HINT_VALUE);
    }
    return frame;
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    if (event.type === "double-click" || event.type === "click") {
      ctx.stack.pop();
      ctx.actions.requestRender();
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
  const items: MenuItem[] = [toggleSettingMenuItem(telegramAnonymousSetting), textSettingMenuItem(telegramApiIdSetting), textSettingMenuItem(telegramApiHashSetting)];
  items.push({
    label: "Clear Telegram cache",
    onSelect: (ctx) => {
      ctx.stack.pop();
      ctx.stack.push(new MenuLayer("Clear saved chats, messages and downloads?", [
        { label: "Clear", onSelect: (confirm) => { confirm.stack.pop(); client.clearCache(); shell.showAlert("Telegram cache cleared."); } },
        { label: "Cancel", onSelect: (confirm) => confirm.stack.pop() },
      ], WINDOW_MENU_LAYOUT));
    },
  });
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

/** The open Telegram window's page, for the assistant's telegram.open_chat; null when closed. */
let openLayer: TelegramLayer | null = null;
/** A chat to show once the window opens (asked for while it was closed). */
let pendingChatId: number | null = null;

/** Show a chat in the Telegram window: now if it is open, else as soon as it opens. */
export function showTelegramChat(chatId: number): void {
  const chat = telegramClient().chat(chatId);
  if (openLayer && chat) openLayer.showChat(chat);
  else pendingChatId = chatId;
}

export function createTelegramAppWindow(options: InProcessAppOptions): InProcessWindow {
  const client = telegramClient();
  const layer = new TelegramLayer(client);
  openLayer = layer;
  const pending = pendingChatId === null ? undefined : client.chat(pendingChatId);
  pendingChatId = null;
  if (pending) layer.showChat(pending);
  const app = createInProcessWindow({
    appId: "telegram",
    windowId: TELEGRAM_WINDOW_ID,
    title: "Telegram",
    iconLetter: "Tg",
    icon: "send",
    closeable: true,
    // A voice message playing keeps the screen on (its card shows the time).
    keepsScreenOn: () => layer.playingVoice,
    actions: options.actions,
    menuItems: () => telegramMenuItems(client),
    receiveTextInput: (text) => layer.receiveText(text),
    startHandwriting: () => layer.writeFromShortcut(),
    receiveVoiceNote: () => layer.receiveVoiceNote(),
    baseLayer: layer,
    submitFrame: options.submitFrame,
    setSurfaceVisible: options.setSurfaceVisible,
    removeSurface: options.removeSurface,
    onClosed: () => {
      if (openLayer === layer) openLayer = null;
      unsubscribe();
      client.closeOpenChat();
      options.onClosed();
    },
  });
  // A new message, read state or chat order repaints the window, at most every
  // WINDOW_REDRAW_MS: busy groups send many updates a second, and one frame shows them all.
  let redrawTimer: ReturnType<typeof setTimeout> | null = null;
  let lastRedrawMs = 0;
  let shown = "";
  const offChange = client.onChange(() => {
    const now = layer.viewSignature();
    if (now === shown) return;
    shown = now;
    if (redrawTimer !== null) return;
    const wait = WINDOW_REDRAW_MS - (Date.now() - lastRedrawMs);
    const redraw = () => { redrawTimer = null; lastRedrawMs = Date.now(); app.requestRender(); };
    if (wait <= 0) redraw();
    else redrawTimer = setTimeout(redraw, wait);
  });
  const offFavorites = onFavoritesChanged(() => app.requestRender());
  const unsubscribe = (): void => {
    offChange();
    if (redrawTimer !== null) clearTimeout(redrawTimer);
    offFavorites();
  };
  client.start();
  return app;
}

/**
 * A message's options. The band reports a double tap as a tap, then the double
 * tap; when the second comes late the tap has already opened these options, so
 * an index double tap soon after they open means "write", as it would in the chat.
 */
class MessageOptionsLayer extends MenuLayer {
  private readonly openedAt = Date.now();

  constructor(items: MenuItem[], private readonly onWrite: () => void) {
    super(null, items, WINDOW_MENU_LAYOUT);
  }

  override async handleInput(event: InputEvent, ctx: LayerContext): Promise<void> {
    if (isIndexDoubleTap(event) && Date.now() - this.openedAt < LATE_DOUBLE_TAP_MS) {
      ctx.stack.pop();
      this.onWrite();
      return;
    }
    await super.handleInput(event, ctx);
  }
}
