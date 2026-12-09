import { type AppDefinition } from "../app-definition";
import { createTelegramAppWindow, TELEGRAM_SURFACE_ID, TELEGRAM_WINDOW_ID } from "./telegram-app";

const telegramApp: AppDefinition = {
  appId: "telegram",
  title: "Telegram",
  icon: "send",
  launch: (ctx) => ctx.launchInProcessApp(TELEGRAM_WINDOW_ID, TELEGRAM_SURFACE_ID, createTelegramAppWindow),
};

export default telegramApp;
