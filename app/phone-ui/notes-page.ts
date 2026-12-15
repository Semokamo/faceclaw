import { Dialogs } from "@nativescript/core";
import { deleteAllNotes, deleteNote, listNotes, onNotesChanged, type Note } from "../apps/notes/notes-store";
import { openSettingsPage, type SettingsRow } from "./settings-list";

/** A note's first line, this long at most, as its row. */
const PREVIEW_CHARS = 60;

function preview(note: Note): string {
  const first = note.text.split("\n")[0]!.trim();
  return first.length > PREVIEW_CHARS ? `${first.slice(0, PREVIEW_CHARS)}…` : first;
}

/** Settings > Notes: the glasses' notes, newest first; tap one to read or delete it. */
export function openNotesPage(): void {
  openSettingsPage({
    title: "Notes",
    watch: (refresh) => onNotesChanged(refresh),
    sections: () => {
      const notes = listNotes();
      if (!notes.length) return [{ rows: [{ kind: "info", label: "No notes", value: "" }] }];
      return [
        {
          footer: "Tap a note to read or delete it.",
          rows: notes.map((note): SettingsRow => ({ kind: "nav", label: preview(note), open: () => void openNote(note) })),
        },
        { rows: [{ kind: "button", label: "Delete all notes", destructive: true, run: () => confirmDeleteAll(notes.length) }] },
      ];
    },
  });
}

async function openNote(note: Note): Promise<void> {
  const answer = await Dialogs.confirm({
    title: new Date(note.atMs).toLocaleString(),
    message: note.text,
    okButtonText: "Delete",
    cancelButtonText: "Close",
  });
  if (answer) deleteNote(note.id);
}

async function confirmDeleteAll(count: number): Promise<void> {
  const answer = await Dialogs.confirm({
    title: "Delete all notes?",
    message: `All ${count} notes go, on the glasses too. This can't be undone.`,
    okButtonText: "Delete all",
    cancelButtonText: "Cancel",
  });
  if (answer) deleteAllNotes();
}
