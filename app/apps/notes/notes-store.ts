import { getStringSetting, onSettingsStoreChanged, setStringSetting } from "../../native/settings-store";

/**
 * Notes: plain text, newest first, kept in the settings store (so every part of the app
 * sees the same list and a change anywhere repaints the Notes window).
 */

export type Note = { id: number; text: string; atMs: number };

const STORAGE_KEY = "notes.items";
/** Notes kept at most; the oldest go first. */
const MAX_NOTES = 500;

export function listNotes(): Note[] {
  try {
    const raw = JSON.parse(getStringSetting(STORAGE_KEY, "[]"));
    if (!Array.isArray(raw)) return [];
    return raw
      .map((note: any) => ({ id: Number(note?.id), text: String(note?.text ?? ""), atMs: Number(note?.atMs) }))
      .filter((note) => Number.isFinite(note.id) && note.text);
  } catch {
    return [];
  }
}

function save(notes: Note[]): void {
  setStringSetting(STORAGE_KEY, JSON.stringify(notes.slice(0, MAX_NOTES)));
}

/** A new note at the top; null when the text is empty. */
export function addNote(text: string, nowMs = Date.now()): Note | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const notes = listNotes();
  const id = Math.max(nowMs, ...notes.map((note) => note.id + 1));
  const note = { id, text: trimmed, atMs: nowMs };
  save([note, ...notes]);
  return note;
}

/** Add text to the end of a note (a new line), keeping its place. */
export function appendToNote(id: number, text: string): void {
  const trimmed = text.trim();
  if (!trimmed) return;
  save(listNotes().map((note) => (note.id === id ? { ...note, text: `${note.text}\n${trimmed}` } : note)));
}

export function deleteNote(id: number): void {
  save(listNotes().filter((note) => note.id !== id));
}

/** Delete several notes at once; how many went. */
export function deleteNotes(ids: number[]): number {
  const notes = listNotes();
  const kept = notes.filter((note) => !ids.includes(note.id));
  save(kept);
  return notes.length - kept.length;
}

export function deleteAllNotes(): void {
  save([]);
}

/** Notes whose text contains `query` (any case), newest first. */
export function searchNotes(query: string): Note[] {
  const wanted = query.trim().toLowerCase();
  return wanted ? listNotes().filter((note) => note.text.toLowerCase().includes(wanted)) : listNotes();
}

export function onNotesChanged(listener: () => void): () => void {
  return onSettingsStoreChanged((key) => {
    if (key === STORAGE_KEY) listener();
  });
}
