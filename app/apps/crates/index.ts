import { type AppDefinition } from "../app-definition";
import { createCratesAppWindow, CRATES_SURFACE_ID, CRATES_WINDOW_ID } from "./crates-app";

/** Crates: a box-pushing puzzle, its levels in order, going on where it was left. */
const cratesApp: AppDefinition = {
  appId: "crates",
  title: "Crates",
  icon: "package",
  launch: (ctx) => ctx.launchInProcessApp(CRATES_WINDOW_ID, CRATES_SURFACE_ID, createCratesAppWindow),
};

export default cratesApp;
