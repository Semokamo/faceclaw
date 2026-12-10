import { type AppDefinition } from "../app-definition";
import { registerAppActionTools } from "../../assistant/app-action-tools";
import { createTelegramAppWindow, TELEGRAM_SURFACE_ID, TELEGRAM_WINDOW_ID } from "./telegram-app";

const telegramApp: AppDefinition = {
  appId: "telegram",
  title: "Telegram",
  icon: "send",
  // The assistant's Telegram and music-library tools (open a chat, send, play a song).
  boot: (ctx) => registerAppActionTools((appId) => ctx.launchApp(appId)),
  launch: (ctx) => ctx.launchInProcessApp(TELEGRAM_WINDOW_ID, TELEGRAM_SURFACE_ID, createTelegramAppWindow),
};

export default telegramApp;
