import { addNote, appendToNote, deleteNotes, listNotes, searchNotes, type Note } from "../apps/notes/notes-store";
import { toolRegistry, type ToolRegistry, type ToolResult } from "./tool-registry";

/** The assistant's notes tools: write, find, add to and delete the user's notes (the Notes app). */

let registered = false;

/** Notes returned by one notes.find at most. */
const FIND_LIMIT = 20;

export function registerNotesTools(registry: ToolRegistry = toolRegistry): void {
  if (registered) return;
  registered = true;

  registry.registerSystemTool(
    {
      name: "notes.add",
      description: "Save a new note in the user's Notes app (\"note that…\", \"write down…\", \"remember…\").",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string", description: "The note's text." } },
        required: ["text"],
        additionalProperties: false,
      },
    },
    (args) => {
      const note = addNote(String(args?.text ?? ""));
      return note ? ok(`Saved note ${note.id}.`) : err("notes.add needs some text.");
    },
  );

  registry.registerSystemTool(
    {
      name: "notes.find",
      description: "Read the user's notes, newest first: those containing a word or phrase, or the latest ones with no query.",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string", description: "Text to look for (optional)." } },
        additionalProperties: false,
      },
    },
    (args) => {
      const notes = searchNotes(String(args?.query ?? "")).slice(0, FIND_LIMIT);
      return notes.length ? ok(notes.map(describe).join("\n---\n")) : ok("No notes found.");
    },
  );

  registry.registerSystemTool(
    {
      name: "notes.append",
      description: "Add text to the end of an existing note (its id from notes.find).",
      inputSchema: {
        type: "object",
        properties: { id: { type: "number" }, text: { type: "string" } },
        required: ["id", "text"],
        additionalProperties: false,
      },
    },
    (args) => {
      const id = Number(args?.id);
      if (!listNotes().some((note) => note.id === id)) return err("No note has that id.");
      appendToNote(id, String(args?.text ?? ""));
      return ok("Added to the note.");
    },
  );

  registry.registerSystemTool(
    {
      name: "notes.delete",
      description: "Delete notes: one (id) or several (ids), from notes.find. Only the notes the user asked to delete; find them first.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "number", description: "One note's id." },
          ids: { type: "array", items: { type: "number" }, description: "Several notes' ids." },
        },
        additionalProperties: false,
      },
    },
    (args) => {
      const ids = [...(Array.isArray(args?.ids) ? args.ids : []), ...(args?.id !== undefined ? [args.id] : [])].map(Number);
      const known = new Set(listNotes().map((note) => note.id));
      const wanted = ids.filter((id) => known.has(id));
      if (!wanted.length) return err(ids.length ? "No note has that id." : "notes.delete needs an id or ids.");
      const deleted = deleteNotes(wanted);
      return ok(deleted === 1 ? "Deleted the note." : `Deleted ${deleted} notes.`);
    },
  );
}

function describe(note: Note): string {
  return `id ${note.id} (${new Date(note.atMs).toISOString().slice(0, 16).replace("T", " ")}):\n${note.text}`;
}

function ok(content: string): ToolResult {
  return { ok: true, content };
}

function err(error: string): ToolResult {
  return { ok: false, error };
}
