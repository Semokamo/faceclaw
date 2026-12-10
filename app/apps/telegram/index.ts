import { type AppDefinition } from "../app-definition";
import { registerAppActionTools } from "../../assistant/app-action-tools";
import { createTelegramAppWindow, telegramClient, TELEGRAM_SURFACE_ID, TELEGRAM_WINDOW_ID } from "./telegram-app";

const telegramApp: AppDefinition = {
  appId: "telegram",
  title: "Telegram",
  icon: "send",
  // The assistant's Telegram and music-library tools (open a chat, send, play a song).
  // Telegram connects at startup, so the assistant can open and send to chats (and the
  // hub card is current) before the window has ever been opened.
  boot: (ctx) => {
    telegramClient().start();
    registerAppActionTools((appId) => ctx.launchApp(appId));
  },
  launch: (ctx) => ctx.launchInProcessApp(TELEGRAM_WINDOW_ID, TELEGRAM_SURFACE_ID, createTelegramAppWindow),
};

export default telegramApp;
