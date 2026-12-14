/**
 * Telegram's settings. The API ID and hash (from my.telegram.org) are kept;
 * the phone number, login code and password are one-shot entries: the app
 * submits each to Telegram and clears it straight away.
 */
import { ConfigSettingBoolean, ConfigSettingString } from "../../ui/dashboard-settings";
import { TELEGRAM_BUILD_API_HASH, TELEGRAM_BUILD_API_ID } from "./telegram-build-keys";

/** Read chats without telling senders: no read receipts ("seen") are sent. */
export const telegramAnonymousSetting = new ConfigSettingBoolean({
  id: "telegram-anonymous",
  label: "Read anonymously",
  storageKey: "telegram.anonymous",
  defaultValue: false,
  description: "Open chats without marking their messages as seen.",
});

export const telegramApiIdSetting = new ConfigSettingString({
  id: "telegram-api-id",
  label: "API ID",
  storageKey: "telegram.apiId",
  defaultValue: "",
  dynamicDefault: () => TELEGRAM_BUILD_API_ID || undefined,
  editorTitle: "Telegram API ID (my.telegram.org)",
  glassesEditTitle: "Edit Telegram API ID",
  normalize: (value) => (value ?? "").replace(/\D/g, ""),
  formatValue: (value) => value || "(not set)",
  description: "The api_id of your app at my.telegram.org > API development tools.",
});

export const telegramApiHashSetting = new ConfigSettingString({
  id: "telegram-api-hash",
  label: "API hash",
  storageKey: "telegram.apiHash",
  defaultValue: "",
  dynamicDefault: () => TELEGRAM_BUILD_API_HASH || undefined,
  inputKind: "password",
  editorTitle: "Telegram API hash (my.telegram.org)",
  glassesEditTitle: "Edit Telegram API hash",
  normalize: (value) => (value ?? "").trim(),
  formatValue: (value) => (value ? `${value.slice(0, 4)}...` : "(not set)"),
  description: "The api_hash of your app at my.telegram.org.",
});

export const telegramPhoneEntry = new ConfigSettingString({
  id: "telegram-phone-entry",
  label: "Phone number",
  storageKey: "telegram.entry.phone",
  defaultValue: "",
  inputKind: "text",
  editorTitle: "Your Telegram phone number, with country code (+1...)",
  glassesEditTitle: "Enter phone number",
  formatValue: () => "",
  description: "Sent to Telegram to sign in, then cleared.",
});

export const telegramCodeEntry = new ConfigSettingString({
  id: "telegram-code-entry",
  label: "Login code",
  storageKey: "telegram.entry.code",
  defaultValue: "",
  inputKind: "text",
  editorTitle: "The login code Telegram sent you",
  glassesEditTitle: "Enter login code",
  formatValue: () => "",
  description: "Sent to Telegram to sign in, then cleared.",
});

export const telegramPasswordEntry = new ConfigSettingString({
  id: "telegram-password-entry",
  label: "Two-step password",
  storageKey: "telegram.entry.password",
  defaultValue: "",
  inputKind: "password",
  editorTitle: "Your Telegram two-step verification password",
  glassesEditTitle: "Enter password",
  formatValue: () => "",
  description: "Sent to Telegram to sign in, then cleared.",
});
