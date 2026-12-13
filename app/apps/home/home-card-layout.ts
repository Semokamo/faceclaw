import { getStringSetting, setStringSetting } from "../../native/settings-store";

/**
 * Which cards the home screen (hub) shows on its right half, and in what order:
 * chosen on the phone (Settings > Hub cards). Stored as the card ids in order,
 * a hidden one prefixed with HIDDEN_MARK; cards added in a later version join
 * at the end, shown.
 */
const LAYOUT_KEY = "home.cards";
const HIDDEN_MARK = "-";

/** Every hub card's id (its app) and name, in the default order. */
export const HUB_CARDS: ReadonlyArray<{ id: string; title: string }> = [
  { id: "telegram", title: "Telegram" },
  { id: "notifications", title: "Notifications" },
  { id: "calendar", title: "Calendar" },
  { id: "health", title: "Health" },
  { id: "stocks", title: "Stocks" },
  { id: "weather", title: "Weather" },
  { id: "music", title: "Music" },
  { id: "launcher", title: "Apps" },
];

export type HubCardEntry = { id: string; title: string; shown: boolean };

const listeners = new Set<() => void>();

export function hubCardLayout(): HubCardEntry[] {
  const known = new Map(HUB_CARDS.map((card) => [card.id, card.title]));
  const entries: HubCardEntry[] = [];
  for (const part of getStringSetting(LAYOUT_KEY, "").split(",")) {
    const raw = part.trim();
    const shown = !raw.startsWith(HIDDEN_MARK);
    const id = shown ? raw : raw.slice(HIDDEN_MARK.length);
    const title = known.get(id);
    if (title === undefined || entries.some((entry) => entry.id === id)) continue;
    entries.push({ id, title, shown });
  }
  for (const card of HUB_CARDS) {
    if (!entries.some((entry) => entry.id === card.id)) entries.push({ ...card, shown: true });
  }
  return entries;
}

/** The ids of the shown cards, top to bottom. */
export function shownHubCardIds(): string[] {
  return hubCardLayout().filter((entry) => entry.shown).map((entry) => entry.id);
}

function save(entries: readonly HubCardEntry[]): void {
  setStringSetting(LAYOUT_KEY, entries.map((entry) => (entry.shown ? entry.id : HIDDEN_MARK + entry.id)).join(","));
  for (const listener of Array.from(listeners)) listener();
}

/** Show or hide a card. Returns false when it is the last shown one (the hub needs one). */
export function toggleHubCard(id: string): boolean {
  const entries = hubCardLayout();
  const entry = entries.find((item) => item.id === id);
  if (!entry) return false;
  if (entry.shown && entries.filter((item) => item.shown).length === 1) return false;
  entry.shown = !entry.shown;
  save(entries);
  return true;
}

/** Move a card one place up (-1) or down (+1). */
export function moveHubCard(id: string, delta: -1 | 1): void {
  const entries = hubCardLayout();
  const index = entries.findIndex((item) => item.id === id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= entries.length) return;
  [entries[index], entries[target]] = [entries[target]!, entries[index]!];
  save(entries);
}

export function resetHubCards(): void {
  setStringSetting(LAYOUT_KEY, "");
  for (const listener of Array.from(listeners)) listener();
}

export function onHubCardsChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
