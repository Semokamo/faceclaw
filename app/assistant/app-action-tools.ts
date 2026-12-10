import { mediaControllerBridge } from "../native/media-controller";
import { showTelegramChat, telegramClient } from "../apps/telegram/telegram-app";
import { type TelegramChat } from "../apps/telegram/telegram-client";
import { shell } from "../ui/shell/shell";
import { toolRegistry, type ToolRegistry, type ToolResult } from "./tool-registry";

/**
 * Assistant tools that act inside apps: Telegram (find a chat, open it, send a message)
 * and the phone's music library (play a song, artist, album or playlist). apps.launch
 * (window-tools.ts) opens apps; these do something in them.
 */

let registered = false;

/** Time for a search on Telegram's servers plus the send or open. */
const TELEGRAM_TIMEOUT_MS = 20_000;
/** A send waits for the wearer to confirm it on the lenses (which gives up after a minute). */
const SEND_TIMEOUT_MS = 90_000;

export function registerAppActionTools(launchApp: (appId: string) => Promise<void>, registry: ToolRegistry = toolRegistry): void {
  if (registered) return;
  registered = true;

  const telegramReady = () => telegramClient().state === "ready";

  registry.register({
    spec: {
      name: "telegram.find_chats",
      description: "Find the user's Telegram chats, groups, channels or contacts whose name matches a query. Use it to check who a name refers to before opening a chat or sending a message.",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string", description: "A name, or part of one." } },
        required: ["query"],
        additionalProperties: false,
      },
      availability: "always",
      timeoutMs: TELEGRAM_TIMEOUT_MS,
    },
    handler: async (args) => {
      const chats = await telegramClient().findChats(String(args?.query ?? ""));
      if (!chats.length) return err("No Telegram chat matches that name.");
      return ok(chats.map(describeChat).join("\n"));
    },
    isAvailable: telegramReady,
  });

  registry.register({
    spec: {
      name: "telegram.open_chat",
      description: "Open a Telegram chat on the glasses, at its first unread message. Use for \"open my chat with Sara\" or \"show the family group\".",
      inputSchema: {
        type: "object",
        properties: { chat: { type: "string", description: "The chat's name (or its id from telegram.find_chats)." } },
        required: ["chat"],
        additionalProperties: false,
      },
      availability: "always",
      timeoutMs: TELEGRAM_TIMEOUT_MS,
    },
    handler: async (args) => {
      const chat = await resolveChat(String(args?.chat ?? ""));
      if (!chat) return err("No Telegram chat matches that name.");
      showTelegramChat(chat.id);
      shell.wake("window");
      await launchApp("telegram");
      return ok(`Opened ${chat.title}.`);
    },
    isAvailable: telegramReady,
  });

  registry.register({
    spec: {
      name: "telegram.send_message",
      description:
        "Send a Telegram text message to a chat or person, as the user, when they ask (\"send this to Zohreh on Telegram\", \"tell Ali I'm late\"). Send their words, not a paraphrase. The user sees the exact message and recipient on the lenses and confirms with a tap before it goes; the result says whether it was sent or cancelled. If several chats match the name, the tool lists them: ask the user which one, then call again with its id.",
      inputSchema: {
        type: "object",
        properties: {
          chat: { type: "string", description: "The recipient's name (or the chat id from telegram.find_chats)." },
          text: { type: "string", description: "The message to send." },
        },
        required: ["chat", "text"],
        additionalProperties: false,
      },
      availability: "always",
      timeoutMs: SEND_TIMEOUT_MS,
    },
    handler: async (args) => {
      const text = String(args?.text ?? "").trim();
      if (!text) return err("telegram.send_message needs the text to send.");
      const found = await findRecipient(String(args?.chat ?? ""));
      if (found.length === 0) return err("No Telegram chat matches that name.");
      if (found.length > 1) {
        return err(`More than one chat matches; ask the user which one:\n${found.map(describeChat).join("\n")}`);
      }
      const chat = found[0]!;
      if (!(await shell.confirm(`Send to ${chat.title}?`, text))) return ok("The user cancelled; nothing was sent.");
      await telegramClient().sendTextTo(chat.id, text);
      return ok(`Sent to ${chat.title}: ${text}`);
    },
    isAvailable: telegramReady,
  });

  if (mediaControllerBridge.playFromLibrary) {
    registry.register({
      spec: {
        name: "media.play_from_library",
        description:
          "Play music from the user's Apple Music library on the phone: a song, an artist, an album or a playlist. Use for \"play Bohemian Rhapsody\", \"play some Adele\", \"play my workout playlist\".",
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string", description: "The song, artist, album or playlist name." },
            kind: { type: "string", enum: ["any", "song", "artist", "album", "playlist"], description: "What the query names (default any)." },
          },
          required: ["query"],
          additionalProperties: false,
        },
        availability: "always",
      },
      handler: async (args) => {
        const query = String(args?.query ?? "").trim();
        if (!query) return err("media.play_from_library needs a query.");
        const kind = ["song", "artist", "album", "playlist"].includes(args?.kind) ? args.kind : "any";
        const playing = await mediaControllerBridge.playFromLibrary!(query, kind);
        return playing ? ok(`Playing ${playing}.`) : err(`Nothing in the music library matches "${query}".`);
      },
    });
  }
}

/**
 * The chats a recipient could mean: one for an id or an exact name (or a single match),
 * else every match, for the assistant to ask which.
 */
async function findRecipient(name: string): Promise<TelegramChat[]> {
  const client = telegramClient();
  const id = Number(name);
  const byId = Number.isFinite(id) && id !== 0 ? client.chat(id) : undefined;
  if (byId) return [byId];
  const chats = await client.findChats(name);
  const exact = chats.filter((chat) => chat.title.toLowerCase() === name.trim().toLowerCase());
  return exact.length === 1 ? exact : chats;
}

/** A chat named (or numbered) as the model gave it: an exact id, else the best name match. */
async function resolveChat(name: string): Promise<TelegramChat | null> {
  const client = telegramClient();
  const id = Number(name);
  if (Number.isFinite(id) && id !== 0 && client.chat(id)) return client.chat(id) ?? null;
  const chats = await client.findChats(name);
  const exact = chats.find((chat) => chat.title.toLowerCase() === name.trim().toLowerCase());
  return exact ?? chats[0] ?? null;
}

function describeChat(chat: TelegramChat): string {
  const unread = chat.unread > 0 ? `, ${chat.unread} unread` : "";
  return `${chat.title} (${chat.kind}, id ${chat.id}${unread})`;
}

function ok(content: string): ToolResult {
  return { ok: true, content };
}

function err(error: string): ToolResult {
  return { ok: false, error };
}
