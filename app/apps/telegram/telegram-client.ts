/**
 * The Telegram session: one TDLib client driven over its JSON interface,
 * tracking sign-in, the main chat list and the open chat. Platform access
 * (the native TDLib, timers, folders, credentials) is injected, so this runs
 * unchanged under the node tests with a fake TDLib.
 */
import { compareChatOrder, messageContentText, photoCaption, photoFileId, photoPreview, replyToMessageId, voiceFileId, normalizeLoginCode, normalizePhoneNumber, userDisplayName } from "./telegram-core";
import { nameCloseness } from "./name-match";
import { telegramAnonymousSetting } from "./telegram-settings";

/** The native TDLib JSON client (FaceclawTelegram on iOS). */
/** How many chats findChats offers at most. */
const FIND_CHATS_LIMIT = 5;
export interface TdJson {
  createClient(): number;
  send(clientId: number, request: string): void;
  /** Next update or response for any client, or null when none is waiting. */
  receive(): string | null;
  execute(request: string): string | null;
}

export type TelegramEnvironment = {
  tdjson: TdJson | null;
  apiId(): string;
  apiHash(): string;
  /** Folder for TDLib's database and downloaded files. */
  dataDirectory(): string;
  setInterval(handler: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  deviceModel: string;
  applicationVersion: string;
  /** The saved snapshot (see TelegramClient's cache), or null; absent in tests. */
  readCache?(): string | null;
  writeCache?(text: string): void;
};

export type TelegramAuthState =
  | "unsupported" // no TDLib in this build
  | "needs-keys" // api_id / api_hash not set
  | "starting"
  | "needs-phone"
  | "needs-code"
  | "needs-password"
  | "ready"
  | "closed"
  | "error";

/**
 * Which list a chat belongs in. Telegram's "supergroups" (most large or
 * modern groups) count as groups; only channels are kept apart.
 */
export type TelegramChatKind = "chat" | "group" | "channel";

export type TelegramChat = {
  id: number;
  kind: TelegramChatKind;
  title: string;
  order: string;
  lastText: string;
  lastSender: string;
  lastDate: number;
  unread: number;
  /** My newest message the other side has read (for the read ticks). */
  lastReadOutbox: number;
  /** The newest incoming message I have read; newer incoming ones are unread. */
  lastReadInbox: number;
};

/** One reaction under a message: its emoji, how many, and whether I gave it. */
export type TelegramReaction = { emoji: string; count: number; mine: boolean };

export type TelegramMessage = {
  id: number;
  chatId: number;
  sender: string;
  outgoing: boolean;
  text: string;
  date: number;
  /** The message this one answers, in the same chat. */
  replyToId: number | null;
  photoFileId: number | null;
  /** A small size of the photo, drawn in the bubble; its caption is `caption`. */
  photo: { fileId: number; width: number; height: number; label?: string } | null;
  caption: string;
  voiceFileId: number | null;
  reactions: TelegramReaction[];
};

/** How often TDLib's queue is drained, and the most responses taken per drain. */
export const POLL_INTERVAL_MS = 100;
/** How often the update and redraw counts are logged (to tell what makes Telegram heavy). */
const STATS_INTERVAL_MS = 60_000;

/** Counts since the last log line: TDLib updates handled, and the hub card's redraws. */
export const telegramStats = { updates: 0, changes: 0, cardRedraws: 0 };
/** The snapshot keeps this many chats (most recent first)... */
const CACHE_CHATS = 100;
/** ...and the newest messages of this many recently opened chats, this many each. */
const CACHE_CHATS_WITH_MESSAGES = 30;
const CACHE_MESSAGES_PER_CHAT = 40;
/** A change is saved after this long without another (TDLib sends bursts). */
const CACHE_SAVE_DELAY_MS = 5_000;
const CACHE_VERSION = 1;
const MAX_RESPONSES_PER_POLL = 200;
/**
 * A poll stops after this long and goes on in the next turn of the event loop, so a burst
 * of updates (opening a busy chat, catching up after a while) never holds the gestures and
 * the glasses' drawing behind it.
 */
const POLL_BUDGET_MS = 12;
/** A poll always handles this many first (cheap ones), however long they take. */
const MIN_RESPONSES_PER_POLL = 20;
/** A poll or a save slower than this is logged, to find what still stalls. */
const SLOW_STEP_MS = 100;
/**
 * Chats and messages load a page at a time, as the list or chat scrolls
 * toward its end (loadMoreChats, loadOlderMessages).
 */
export const CHAT_PAGE_SIZE = 20;
export const MESSAGE_PAGE_SIZE = 15;
/** Messages kept in memory for the open chat; older ones are dropped and reloaded if scrolled back to. */
export const MAX_KEPT_MESSAGES = 300;
/** TDLib download priority (1-32) for a file the wearer asked to see or hear. */
const DOWNLOAD_PRIORITY = 32;
/** getChatHistory may first answer with only what is cached; it is asked again this often to fill a page. */
const HISTORY_TRIES = 2;

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void };

/** TDLib's chat type as a list: private and secret chats, groups (supergroups included), channels. */
export function chatKind(type: any): TelegramChatKind {
  switch (type?.["@type"]) {
    case "chatTypeBasicGroup":
      return "group";
    case "chatTypeSupergroup":
      return type.is_channel ? "channel" : "group";
    default:
      return "chat";
  }
}

export class TelegramClient {
  private clientId: number | null = null;
  private timer: unknown = null;
  private nextExtra = 1;
  private readonly pending = new Map<string, Pending>();
  private readonly chats = new Map<number, TelegramChat>();
  private readonly users = new Map<number, string>();
  private readonly listeners = new Set<() => void>();
  private authState: TelegramAuthState;
  private errorText = "";
  private openChatId: number | null = null;
  private openMessages: TelegramMessage[] = [];
  /** Messages quoted by replies that aren't loaded, and the ones already asked for (open chat only). */
  private quoted = new Map<number, TelegramMessage>();
  private quoteRequests = new Set<number>();
  /** Chats asked for by id (see ensureChat). */
  private chatRequests = new Set<number>();
  /** Sorted chat lists by kind ("all" for every chat), rebuilt after a change. */
  private listCache = new Map<string, TelegramChat[]>();
  /** Inside poll(): changes are announced once when it ends, not per update. */
  private batching = false;
  private batchChanged = false;
  private chatsLoading = false;
  private allChatsLoaded = false;
  private historyLoading = false;
  private historyComplete = false;
  /** The open chat's newest page has been fetched (until then it may show saved messages). */
  private historyFresh = false;
  /** Saved newest messages per chat, most recently opened last (the snapshot's). */
  private readonly cachedMessages = new Map<number, TelegramMessage[]>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly env: TelegramEnvironment) {
    this.authState = env.tdjson ? "needs-keys" : "unsupported";
    this.restoreCache();
  }

  /**
   * The saved snapshot: the chat list and recent chats' newest messages as they last were,
   * so every screen shows something at once and updates in place when TDLib catches up.
   */
  private restoreCache(): void {
    let text: string | null = null;
    try {
      text = this.env.readCache?.() ?? null;
    } catch {
      text = null;
    }
    if (!text) return;
    try {
      const saved = JSON.parse(text);
      if (saved?.version !== CACHE_VERSION) return;
      for (const chat of Array.isArray(saved.chats) ? saved.chats : []) {
        if (typeof chat?.id === "number" && !this.chats.has(chat.id)) this.chats.set(chat.id, chat as TelegramChat);
      }
      for (const [id, messages] of Object.entries(saved.messages ?? {})) {
        // Pictures wait for the chat's fresh history: a saved file number may now be another file.
        if (Array.isArray(messages)) this.cachedMessages.set(Number(id), (messages as TelegramMessage[]).map((message) => ({ ...message, photo: null })));
      }
    } catch {
      // A damaged snapshot is just ignored; the next save replaces it.
    }
  }

  private scheduleSave(): void {
    if (!this.env.writeCache || this.saveTimer !== null) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveCache();
    }, CACHE_SAVE_DELAY_MS);
  }

  private saveCache(): void {
    if (!this.env.writeCache) return;
    if (this.openChatId !== null && this.openMessages.length) this.rememberMessages(this.openChatId, this.openMessages);
    const chats = this.chatList().slice(0, CACHE_CHATS);
    const messages: Record<string, TelegramMessage[]> = {};
    for (const [id, list] of this.cachedMessages) messages[String(id)] = list;
    const started = Date.now();
    try {
      this.env.writeCache(JSON.stringify({ version: CACHE_VERSION, chats, messages }));
      const took = Date.now() - started;
      if (took > SLOW_STEP_MS) console.warn(`telegram: saving the snapshot took ${took} ms`);
    } catch (error) {
      console.warn("telegram: saving the cache failed", error);
    }
  }

  /** Keep a chat's newest messages for next time, as the most recently opened. */
  private rememberMessages(chatId: number, list: readonly TelegramMessage[]): void {
    this.cachedMessages.delete(chatId);
    this.cachedMessages.set(chatId, list.slice(-CACHE_MESSAGES_PER_CHAT));
    while (this.cachedMessages.size > CACHE_CHATS_WITH_MESSAGES) {
      this.cachedMessages.delete(this.cachedMessages.keys().next().value!);
    }
  }

  /**
   * Forget the saved snapshot and TDLib's downloaded files (photos, voice notes); chats and
   * messages load again from Telegram.
   */
  clearCache(): void {
    this.cachedMessages.clear();
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    try {
      this.env.writeCache?.("");
    } catch {
      // Nothing saved to clear.
    }
    if (this.authState === "ready") {
      this.request({ "@type": "optimizeStorage", size: 0, ttl: 0, count: 0, immunity_delay: 0 }).catch(() => {});
    }
  }

  get state(): TelegramAuthState {
    return this.authState;
  }

  get error(): string {
    return this.errorText;
  }

  get openChat(): number | null {
    return this.openChatId;
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Start (or restart after an error or new keys). Safe to call repeatedly. */
  start(): void {
    const tdjson = this.env.tdjson;
    if (!tdjson) return this.setState("unsupported");
    if (!/^\d+$/.test(this.env.apiId().trim()) || !this.env.apiHash().trim()) return this.setState("needs-keys");
    if (this.clientId !== null && this.authState !== "error" && this.authState !== "closed") return;
    try {
      tdjson.execute(JSON.stringify({ "@type": "setLogVerbosityLevel", new_verbosity_level: 1 }));
      this.clientId = tdjson.createClient();
      this.errorText = "";
      this.setState("starting");
      // The first request starts the client; its updates then drive sign-in.
      this.send({ "@type": "getOption", name: "version" });
      if (this.timer === null) {
        this.timer = this.env.setInterval(() => this.poll(), POLL_INTERVAL_MS);
        this.env.setInterval(() => {
          console.log(`telegram: per minute: ${telegramStats.updates} updates, ${telegramStats.changes} changes, ${telegramStats.cardRedraws} hub card redraws`);
          telegramStats.updates = telegramStats.changes = telegramStats.cardRedraws = 0;
        }, STATS_INTERVAL_MS);
      }
    } catch (error) {
      this.fail(error);
    }
  }

  /** Drain TDLib's queue. */
  poll(): void {
    const tdjson = this.env.tdjson;
    if (!tdjson) return;
    this.batching = true;
    const started = Date.now();
    let more = false;
    try {
      more = this.drain(tdjson, started + POLL_BUDGET_MS);
    } finally {
      this.batching = false;
      if (this.batchChanged) {
        this.batchChanged = false;
        this.notify();
      }
    }
    const took = Date.now() - started;
    if (took > SLOW_STEP_MS) console.warn(`telegram: a poll took ${took} ms`);
    // Out of time with updates still waiting: carry on soon, after whatever input is queued.
    if (more && !this.morePending) {
      this.morePending = true;
      setTimeout(() => { this.morePending = false; this.poll(); }, 0);
    }
  }

  private morePending = false;

  /** Handle waiting updates until none is left (false) or the time is up (true: more may wait). */
  private drain(tdjson: TdJson, deadline: number): boolean {
    for (let count = 0; count < MAX_RESPONSES_PER_POLL; count++) {
      if (count >= MIN_RESPONSES_PER_POLL && Date.now() >= deadline) return true;
      let raw: string | null;
      try {
        raw = tdjson.receive();
      } catch (error) {
        this.fail(error);
        return false;
      }
      if (!raw) return false;
      let message: any;
      try {
        message = JSON.parse(raw);
      } catch {
        continue;
      }
      if (message?.["@client_id"] !== undefined && message["@client_id"] !== this.clientId) continue;
      try {
        this.handle(message);
      } catch (error) {
        console.warn("telegram: handling an update failed", error);
      }
    }
    return true;
  }

  submitPhoneNumber(text: string): void {
    const phone = normalizePhoneNumber(text);
    if (this.authState !== "needs-phone" || phone.replace("+", "").length < 5) return;
    this.request({ "@type": "setAuthenticationPhoneNumber", phone_number: phone }).catch((error) => this.reportError(error));
  }

  submitCode(text: string): void {
    const code = normalizeLoginCode(text);
    if (this.authState !== "needs-code" || !code) return;
    this.request({ "@type": "checkAuthenticationCode", code }).catch((error) => this.reportError(error));
  }

  submitPassword(text: string): void {
    if (this.authState !== "needs-password" || !text) return;
    this.request({ "@type": "checkAuthenticationPassword", password: text }).catch((error) => this.reportError(error));
  }

  logOut(): void {
    if (this.clientId === null) return;
    this.send({ "@type": "logOut" });
  }

  /** The main chat list (one kind of chat, or all), most recent first. */
  chatList(kind?: TelegramChatKind): readonly TelegramChat[] {
    const key = kind ?? "all";
    let list = this.listCache.get(key);
    if (!list) {
      list = Array.from(this.chats.values())
        .filter((chat) => chat.order !== "0" && (!kind || chat.kind === kind))
        .sort((a, b) => compareChatOrder(a.order, b.order));
      this.listCache.set(key, list);
    }
    return list;
  }

  /** A page of chats is on its way. */
  get chatsLoadingNow(): boolean {
    return this.chatsLoading;
  }

  /** Whether every chat in the main list has been loaded. */
  get chatsComplete(): boolean {
    return this.allChatsLoaded;
  }

  /** Load the next page of chats, unless one is loading or all are in. */
  loadMoreChats(): void {
    if (this.authState !== "ready" || this.chatsLoading || this.allChatsLoaded) return;
    this.chatsLoading = true;
    this.request({ "@type": "loadChats", chat_list: { "@type": "chatListMain" }, limit: CHAT_PAGE_SIZE })
      // 404: every chat is already loaded.
      .catch(() => { this.allChatsLoaded = true; })
      .finally(() => {
        this.chatsLoading = false;
        this.changed();
      });
  }

  /** Whether the open chat's first message is loaded. */
  get messagesComplete(): boolean {
    return this.historyComplete;
  }

  /** How many quoted (replied-to) messages are loaded: a new one changes a bubble. */
  get quotedCount(): number {
    return this.quoted.size;
  }

  /** Counts pictures that finished loading for bubbles: each one repaints the chat. */
  get mediaRevision(): number {
    return this.mediaLoads;
  }

  noteMediaLoaded(): void {
    this.mediaLoads++;
    this.changed();
  }

  private mediaLoads = 0;

  get messagesLoading(): boolean {
    return this.historyLoading;
  }

  /** Oldest first. */
  messages(): readonly TelegramMessage[] {
    return this.openMessages;
  }

  chatTitle(chatId: number): string {
    return this.chats.get(chatId)?.title ?? "";
  }

  async openChatById(chatId: number): Promise<void> {
    if (this.openChatId !== null && this.openChatId !== chatId) this.closeOpenChat();
    this.openChatId = chatId;
    // What it showed last time, at once; the newest page replaces it below.
    this.openMessages = [...(this.cachedMessages.get(chatId) ?? [])];
    this.quoted.clear();
    this.quoteRequests.clear();
    this.historyComplete = false;
    this.historyLoading = false;
    this.historyFresh = false;
    this.changed();
    this.send({ "@type": "openChat", chat_id: chatId });
    await this.loadOlderMessages();
    this.markRead();
  }

  /** Load the page of messages before the oldest one loaded in the open chat. */
  async loadOlderMessages(): Promise<void> {
    const chatId = this.openChatId;
    if (chatId === null || this.historyLoading || this.historyComplete) return;
    // At the kept limit an older page would only push the newest messages out, and the
    // next load would fetch the same page again (a loop that ran until the app crashed).
    if (this.historyFresh && this.openMessages.length >= MAX_KEPT_MESSAGES) return;
    this.historyLoading = true;
    this.changed();
    try {
      const byId = new Map<number, TelegramMessage>();
      // The first load after opening fetches the newest page, even over saved messages.
      const fresh = !this.historyFresh;
      let fromId = fresh ? 0 : this.openMessages[0]?.id ?? 0;
      for (let attempt = 0; attempt < HISTORY_TRIES && byId.size < MESSAGE_PAGE_SIZE; attempt++) {
        const result = await this.request({
          "@type": "getChatHistory", chat_id: chatId, from_message_id: fromId, offset: 0,
          limit: MESSAGE_PAGE_SIZE - byId.size, only_local: false,
        });
        if (this.openChatId !== chatId) return;
        const batch: any[] = Array.isArray(result?.messages) ? result.messages : [];
        if (!batch.length) {
          this.historyComplete = true;
          break;
        }
        for (const raw of batch) byId.set(raw.id, this.toMessage(raw));
        fromId = batch[batch.length - 1].id;
      }
      // Keep anything that arrived while the page loaded; saved messages only where they
      // still join up with the fresh page and weren't deleted inside its range.
      const fetched = Array.from(byId.keys());
      const oldestFetched = fetched.length ? Math.min(...fetched) : Infinity;
      for (const message of this.openMessages) {
        if (fresh && message.id >= oldestFetched && !byId.has(message.id)) continue;
        // A freshly fetched copy wins: saved ones have no photo (its file number goes stale).
        if (!byId.has(message.id)) byId.set(message.id, message);
      }
      if (fresh) {
        this.historyFresh = true;
        // Saved messages older than the fresh page join up only if the page reached back to
        // the newest saved one (or there were no newer ones); otherwise there would be a hole.
        const saved = this.openMessages.filter((message) => message.id < oldestFetched);
        const newestSaved = this.openMessages.reduce((max, message) => Math.max(max, message.id), 0);
        const joined = this.historyComplete || fetched.includes(newestSaved) || newestSaved < oldestFetched && fetched.length < MESSAGE_PAGE_SIZE;
        if (!joined) for (const message of saved) byId.delete(message.id);
      }
      this.openMessages = Array.from(byId.values()).sort((a, b) => a.id - b.id).slice(-MAX_KEPT_MESSAGES);
    } finally {
      if (this.openChatId === chatId) this.historyLoading = false;
      this.changed();
    }
  }

  closeOpenChat(): void {
    if (this.openChatId === null) return;
    this.send({ "@type": "closeChat", chat_id: this.openChatId });
    if (this.openMessages.length) this.rememberMessages(this.openChatId, this.openMessages);
    this.openChatId = null;
    this.openMessages = [];
    this.changed();
  }

  /**
   * A message of the open chat by id, for reply quotes: from what is loaded,
   * else fetched once (the view repaints when it arrives).
   */
  messageById(messageId: number): TelegramMessage | null {
    const loaded = this.openMessages.find((message) => message.id === messageId) ?? this.quoted.get(messageId);
    if (loaded) return loaded;
    const chatId = this.openChatId;
    if (chatId === null || this.quoteRequests.has(messageId)) return null;
    this.quoteRequests.add(messageId);
    this.request({ "@type": "getMessage", chat_id: chatId, message_id: messageId })
      .then((raw) => {
        if (this.openChatId !== chatId) return;
        this.quoted.set(messageId, this.toMessage(raw));
        this.changed();
      })
      .catch(() => {});
    return null;
  }

  /**
   * A message's media files as Telegram has them now. File numbers kept from an earlier run
   * (the saved snapshot) can point at another file, so playing or viewing asks first.
   */
  async freshMedia(messageId: number): Promise<{ photoFileId: number | null; voiceFileId: number | null }> {
    const chatId = this.openChatId;
    if (chatId === null) throw new Error("No chat is open");
    const raw = await this.request({ "@type": "getMessage", chat_id: chatId, message_id: messageId });
    return { photoFileId: photoFileId(raw?.content), voiceFileId: voiceFileId(raw?.content) };
  }

  /** Download a file (a photo, a voice message) and give its path on the phone. */
  async downloadFile(fileId: number): Promise<string> {
    const file = await this.request({ "@type": "downloadFile", file_id: fileId, priority: DOWNLOAD_PRIORITY, offset: 0, limit: 0, synchronous: true });
    const path = file?.local?.path;
    if (!file?.local?.is_downloading_completed || typeof path !== "string" || !path) throw new Error("Download failed");
    return path;
  }

  /** A chat by id. */
  chat(chatId: number): TelegramChat | undefined {
    return this.chats.get(chatId);
  }

  /** A chat by id, asking Telegram for it once if it isn't loaded (it arrives as an update). */
  ensureChat(chatId: number): TelegramChat | undefined {
    const chat = this.chats.get(chatId);
    if (chat || this.authState !== "ready" || this.chatRequests.has(chatId)) return chat;
    this.chatRequests.add(chatId);
    this.request({ "@type": "getChat", chat_id: chatId }).catch(() => {});
    return undefined;
  }

  /**
   * Chats and people whose name matches `query` (my chats first, then my contacts), best
   * match first. For the assistant: "message Sara", "open the family group".
   */
  async findChats(query: string, limit = FIND_CHATS_LIMIT): Promise<TelegramChat[]> {
    const wanted = query.trim();
    if (!wanted || this.authState !== "ready") return [];
    const ids: number[] = [];
    for (const method of ["searchChats", "searchChatsOnServer"]) {
      if (ids.length >= limit) break;
      const found = await this.request({ "@type": method, query: wanted, limit }).catch(() => null);
      for (const id of found?.chat_ids ?? []) if (!ids.includes(Number(id))) ids.push(Number(id));
    }
    if (ids.length < limit) {
      // A contact I have never written to has no chat yet: make the private one.
      const contacts = await this.request({ "@type": "searchContacts", query: wanted, limit }).catch(() => null);
      for (const userId of contacts?.user_ids ?? []) {
        const chat = await this.request({ "@type": "createPrivateChat", user_id: userId, force: false }).catch(() => null);
        const id = Number(chat?.id);
        if (id && !ids.includes(id)) ids.push(id);
      }
    }
    if (ids.length < limit) {
      // Telegram's search wants the name spelled right; speech often gets it nearly right.
      const close = [...this.chats.values()]
        .map((chat) => ({ chat, closeness: nameCloseness(wanted, chat.title) }))
        .filter(({ chat, closeness }) => closeness > 0 && !ids.includes(chat.id))
        .sort((a, b) => b.closeness - a.closeness);
      for (const { chat } of close) if (ids.length < limit) ids.push(chat.id);
    }
    const chats: TelegramChat[] = [];
    for (const id of ids.slice(0, limit)) {
      let chat = this.chats.get(id);
      if (!chat) {
        const raw = await this.request({ "@type": "getChat", chat_id: id }).catch(() => null);
        if (raw) this.handleNewChat(raw);
        chat = this.chats.get(id);
      }
      if (chat) chats.push(chat);
    }
    return chats;
  }

  /** Send text to a chat by id, open or not. */
  async sendTextTo(chatId: number, text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;
    await this.request({
      "@type": "sendMessage",
      chat_id: chatId,
      input_message_content: { "@type": "inputMessageText", text: { "@type": "formattedText", text: trimmed } },
    });
  }

  /** Send text to the open chat, as a reply to `replyToId` when given. */
  async sendText(text: string, replyToId?: number): Promise<void> {
    const chatId = this.openChatId;
    const trimmed = text.trim();
    if (chatId === null || !trimmed) return;
    await this.request({
      "@type": "sendMessage",
      chat_id: chatId,
      ...(replyToId ? { reply_to: { "@type": "inputMessageReplyToMessage", message_id: replyToId } } : {}),
      input_message_content: { "@type": "inputMessageText", text: { "@type": "formattedText", text: trimmed } },
    });
  }

  /** Give my reaction to a message in the open chat, or take it back. */
  async react(messageId: number, emoji: string, add: boolean): Promise<void> {
    const chatId = this.openChatId;
    if (chatId === null) return;
    const reactionType = { "@type": "reactionTypeEmoji", emoji };
    await this.request(add
      ? { "@type": "addMessageReaction", chat_id: chatId, message_id: messageId, reaction_type: reactionType, is_big: false, update_recent_reactions: true }
      : { "@type": "removeMessageReaction", chat_id: chatId, message_id: messageId, reaction_type: reactionType });
  }

  /** Send an audio file as a voice message to the open chat (a reply to `replyToId` when given). */
  async sendVoiceNote(path: string, seconds: number, replyToId?: number): Promise<void> {
    const chatId = this.openChatId;
    if (chatId === null) return;
    await this.request({
      "@type": "sendMessage",
      chat_id: chatId,
      ...(replyToId ? { reply_to: { "@type": "inputMessageReplyToMessage", message_id: replyToId } } : {}),
      input_message_content: {
        "@type": "inputMessageVoiceNote",
        // TDLib 1.8.72 wraps the file and its length in an inputVoiceNote.
        voice_note: {
          "@type": "inputVoiceNote",
          voice_note: { "@type": "inputFileLocal", path },
          duration: Math.max(1, Math.round(seconds)),
          waveform: "",
        },
      },
    });
  }

  // --- TDLib plumbing ---

  private send(request: object): void {
    if (this.clientId === null || !this.env.tdjson) return;
    this.env.tdjson.send(this.clientId, JSON.stringify(request));
  }

  private request(request: object): Promise<any> {
    if (this.clientId === null || !this.env.tdjson) return Promise.reject(new Error("Telegram is not running."));
    const extra = `r${this.nextExtra++}`;
    return new Promise((resolve, reject) => {
      this.pending.set(extra, { resolve, reject });
      this.send({ ...request, "@extra": extra });
    });
  }

  private handle(message: any): void {
    telegramStats.updates++;
    const extra = message["@extra"];
    if (typeof extra === "string" && this.pending.has(extra)) {
      const pending = this.pending.get(extra)!;
      this.pending.delete(extra);
      if (message["@type"] === "error") pending.reject(new Error(String(message.message ?? "Telegram error")));
      else pending.resolve(message);
      return;
    }
    switch (message["@type"]) {
      case "updateAuthorizationState":
        this.handleAuthorization(message.authorization_state);
        return;
      case "updateUser":
        if (message.user?.id !== undefined) this.users.set(message.user.id, userDisplayName(message.user));
        return;
      case "updateNewChat":
        this.handleNewChat(message.chat);
        return;
      case "updateChatTitle":
        this.patchChat(message.chat_id, (chat) => { chat.title = String(message.title ?? ""); });
        return;
      case "updateChatPosition":
        this.patchChat(message.chat_id, (chat) => this.applyPosition(chat, message.position));
        return;
      case "updateChatLastMessage":
        this.patchChat(message.chat_id, (chat) => {
          this.applyLastMessage(chat, message.last_message);
          for (const position of message.positions ?? []) this.applyPosition(chat, position);
        });
        // The open chat also gets its newest message this way, in case its updateNewMessage was missed.
        if (message.chat_id === this.openChatId && message.last_message) this.handleNewMessage(message.last_message);
        return;
      case "updateChatReadInbox":
        this.patchChat(message.chat_id, (chat) => {
          chat.unread = Number(message.unread_count ?? 0);
          chat.lastReadInbox = Number(message.last_read_inbox_message_id ?? chat.lastReadInbox);
        });
        return;
      case "updateChatReadOutbox":
        this.patchChat(message.chat_id, (chat) => { chat.lastReadOutbox = Number(message.last_read_outbox_message_id ?? 0); });
        return;
      case "updateMessageInteractionInfo":
        if (message.chat_id !== this.openChatId) return;
        this.openMessages = this.openMessages.map((item) =>
          item.id === message.message_id ? { ...item, reactions: messageReactions(message.interaction_info) } : item);
        this.changed();
        return;
      case "updateNewMessage":
        this.handleNewMessage(message.message);
        return;
      case "updateMessageSendSucceeded":
        this.replaceMessage(message.old_message_id, message.message);
        return;
      default:
        return;
    }
  }

  private handleAuthorization(state: any): void {
    switch (state?.["@type"]) {
      case "authorizationStateWaitTdlibParameters": {
        const directory = this.env.dataDirectory();
        this.request({
          "@type": "setTdlibParameters",
          use_test_dc: false,
          database_directory: `${directory}/db`,
          files_directory: `${directory}/files`,
          database_encryption_key: "",
          use_file_database: true,
          use_chat_info_database: true,
          use_message_database: true,
          use_secret_chats: false,
          api_id: Number(this.env.apiId().trim()),
          api_hash: this.env.apiHash().trim(),
          system_language_code: "en",
          device_model: this.env.deviceModel,
          system_version: "",
          application_version: this.env.applicationVersion,
        }).catch((error) => this.fail(error));
        return;
      }
      case "authorizationStateWaitPhoneNumber":
        return this.setState("needs-phone");
      case "authorizationStateWaitCode":
        return this.setState("needs-code");
      case "authorizationStateWaitPassword":
        return this.setState("needs-password");
      case "authorizationStateReady":
        this.setState("ready");
        this.loadMoreChats();
        return;
      case "authorizationStateWaitEmailAddress":
      case "authorizationStateWaitEmailCode":
      case "authorizationStateWaitRegistration":
      case "authorizationStateWaitOtherDeviceConfirmation":
        this.errorText = "Finish signing in with the Telegram app on your phone first.";
        return this.setState("error");
      case "authorizationStateLoggingOut":
      case "authorizationStateClosing":
        return this.setState("starting");
      case "authorizationStateClosed":
        // After a log out TDLib closes this client; a new one asks for the phone again.
        this.clientId = null;
        this.chats.clear();
        this.allChatsLoaded = false;
        this.chatsLoading = false;
        this.openChatId = null;
        this.openMessages = [];
        this.setState("closed");
        this.start();
        return;
      default:
        return;
    }
  }

  private handleNewChat(raw: any): void {
    if (raw?.id === undefined) return;
    const chat: TelegramChat = {
      id: raw.id,
      kind: chatKind(raw.type),
      title: String(raw.title ?? ""),
      order: "0",
      lastText: "",
      lastSender: "",
      lastDate: 0,
      unread: Number(raw.unread_count ?? 0),
      lastReadOutbox: Number(raw.last_read_outbox_message_id ?? 0),
      lastReadInbox: Number(raw.last_read_inbox_message_id ?? 0),
    };
    this.applyLastMessage(chat, raw.last_message);
    for (const position of raw.positions ?? []) this.applyPosition(chat, position);
    this.chats.set(chat.id, chat);
    this.changed();
  }

  private patchChat(chatId: number, patch: (chat: TelegramChat) => void): void {
    const chat = this.chats.get(chatId);
    if (!chat) return;
    patch(chat);
    this.changed();
  }

  private applyPosition(chat: TelegramChat, position: any): void {
    if (position?.list?.["@type"] !== "chatListMain") return;
    chat.order = String(position.order ?? "0");
  }

  private applyLastMessage(chat: TelegramChat, raw: any): void {
    if (!raw) return;
    const message = this.toMessage(raw);
    chat.lastText = message.text;
    chat.lastSender = message.sender;
    chat.lastDate = message.date;
  }

  private handleNewMessage(raw: any): void {
    if (!raw || raw.chat_id !== this.openChatId) return;
    if (this.openMessages.some((message) => message.id === raw.id)) return;
    // Only newer than what is loaded (an older one comes with its page).
    const newest = this.openMessages[this.openMessages.length - 1];
    if (newest && raw.id < newest.id) return;
    this.openMessages = [...this.openMessages, this.toMessage(raw)].slice(-MAX_KEPT_MESSAGES);
    if (!raw.is_outgoing) this.markRead();
    this.changed();
  }

  private replaceMessage(oldId: number, raw: any): void {
    if (!raw || raw.chat_id !== this.openChatId) return;
    const updated = this.toMessage(raw);
    this.openMessages = this.openMessages.map((message) => (message.id === oldId ? updated : message));
    this.changed();
  }

  private markRead(): void {
    if (this.openChatId === null || !this.openMessages.length || telegramAnonymousSetting.get()) return;
    this.send({
      "@type": "viewMessages",
      chat_id: this.openChatId,
      // The newest page is what the chat shows when it opens.
      message_ids: this.openMessages.slice(-MESSAGE_PAGE_SIZE).map((message) => message.id),
      force_read: true,
    });
  }

  private toMessage(raw: any): TelegramMessage {
    const sender = raw?.sender_id;
    let name = "";
    if (raw?.is_outgoing) name = "Me";
    else if (sender?.["@type"] === "messageSenderUser") name = this.users.get(sender.user_id) ?? "";
    else if (sender?.["@type"] === "messageSenderChat") name = this.chats.get(sender.chat_id)?.title ?? "";
    return {
      id: Number(raw?.id ?? 0),
      chatId: Number(raw?.chat_id ?? 0),
      sender: name,
      outgoing: Boolean(raw?.is_outgoing),
      text: messageContentText(raw?.content),
      date: Number(raw?.date ?? 0),
      replyToId: replyToMessageId(raw),
      photoFileId: photoFileId(raw?.content),
      photo: photoPreview(raw?.content),
      caption: photoCaption(raw?.content),
      voiceFileId: voiceFileId(raw?.content),
      reactions: messageReactions(raw?.interaction_info),
    };
  }

  /** A failed sign-in step: stay on that step and show why. */
  private reportError(error: unknown): void {
    this.errorText = String((error as Error)?.message ?? error);
    this.changed();
  }

  private fail(error: unknown): void {
    this.errorText = String((error as Error)?.message ?? error);
    this.setState("error");
  }

  private setState(state: TelegramAuthState): void {
    if (state !== "error" && state !== this.authState) this.errorText = "";
    this.authState = state;
    this.changed();
  }

  /** Announce a change made outside the client (a download finished), so views repaint. */
  touch(): void {
    this.changed();
  }

  private changed(): void {
    this.listCache.clear();
    this.scheduleSave();
    if (this.batching) this.batchChanged = true;
    else this.notify();
  }

  private notify(): void {
    telegramStats.changes++;
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        console.warn("telegram listener failed", error);
      }
    }
  }
}

/** A message's reactions (emoji ones; paid and custom ones show as a star). */
export function messageReactions(info: any): TelegramReaction[] {
  const list = info?.reactions?.reactions;
  if (!Array.isArray(list)) return [];
  return list
    .map((reaction: any) => ({
      emoji: reaction?.type?.["@type"] === "reactionTypeEmoji" ? String(reaction.type.emoji ?? "") : "★",
      count: Number(reaction?.total_count ?? 0),
      mine: Boolean(reaction?.is_chosen),
    }))
    .filter((reaction: TelegramReaction) => reaction.emoji && reaction.count > 0);
}
