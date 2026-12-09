/**
 * Notifications that already popped up, so the same one never pops up again.
 * iPhone notifications (ANCS) get new ids each time the glasses reconnect and
 * come back as a fresh batch; a notification is recognized by its app, title,
 * text and time instead. Kept in the settings store, newest last, capped.
 */
import { getStringSetting, setStringSetting } from "../../native/settings-store";

const STORAGE_KEY = "notifications.poppedUp";
/** Remembered pop-ups; the oldest are forgotten past this. */
export const MAX_REMEMBERED_POPUPS = 400;

export type PopupIdentity = { packageName: string; title: string; text: string; when: number };

export function popupFingerprint(notification: PopupIdentity): string {
  // Whole seconds: the same notification's time can differ by milliseconds between batches.
  return [notification.packageName, notification.title, notification.text, Math.floor(notification.when / 1000)].join("\u001f");
}

function load(): string[] {
  try {
    const parsed = JSON.parse(getStringSetting(STORAGE_KEY, "[]") || "[]");
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/** True the first time a notification is seen (and remembers it); false for a repeat. */
export function firstPopup(notification: PopupIdentity): boolean {
  const fingerprint = popupFingerprint(notification);
  const seen = load();
  if (seen.includes(fingerprint)) return false;
  seen.push(fingerprint);
  setStringSetting(STORAGE_KEY, JSON.stringify(seen.slice(-MAX_REMEMBERED_POPUPS)));
  return true;
}
