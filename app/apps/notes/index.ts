import { type AppDefinition } from "../app-definition";
import { registerNotesTools } from "../../assistant/notes-tools";
import { createNotesAppWindow, NOTES_SURFACE_ID, NOTES_WINDOW_ID } from "./notes-app";

const notesApp: AppDefinition = {
  appId: "notes",
  title: "Notes",
  icon: "file-text",
  // The assistant's notes.* tools work with no window open.
  boot: () => registerNotesTools(),
  launch: (ctx) => ctx.launchInProcessApp(NOTES_WINDOW_ID, NOTES_SURFACE_ID, createNotesAppWindow),
};

export default notesApp;
