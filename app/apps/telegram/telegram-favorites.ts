import { getStringSetting, setStringSetting } from "../../native/settings-store";

/** Chats chosen on the phone (Settings > Telegram favourites) for the home screen's Telegram card. */
const FAVORITES_KEY = "telegram.favorites";
/** At most this many favourites (the card shows them all at once). */
export const MAX_FAVORITES = 8;

const listeners = new Set<() => void>();

export function favoriteChatIds(): number[] {
  return getStringSetting(FAVORITES_KEY, "")
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((id) => Number.isSafeInteger(id) && id !== 0);
}

export function isFavoriteChat(chatId: number): boolean {
  return favoriteChatIds().includes(chatId);
}

/** Add or remove a favourite. Returns false when adding would pass MAX_FAVORITES. */
export function toggleFavoriteChat(chatId: number): boolean {
  const ids = favoriteChatIds();
  const next = ids.includes(chatId) ? ids.filter((id) => id !== chatId) : [...ids, chatId];
  if (next.length > MAX_FAVORITES) return false;
  setStringSetting(FAVORITES_KEY, next.join(","));
  for (const listener of listeners) listener();
  return true;
}

export function onFavoritesChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Set by the home screen's Telegram card: the app opens on the favourites list. */
let openOnFavorites = false;

export function requestTelegramFavorites(): void {
  openOnFavorites = true;
}

export function takeTelegramFavoritesRequest(): boolean {
  const requested = openOnFavorites;
  openOnFavorites = false;
  return requested;
}
