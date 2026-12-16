import { type AppDefinition } from "../app-definition";
import { createRecorderAppWindow, RECORDER_SURFACE_ID, RECORDER_WINDOW_ID } from "./recorder-app";

/** Recorder: the glasses' microphone to WAV files (Files > Faceclaw > Recordings), played back on the phone. */
const recorderApp: AppDefinition = {
  appId: "recorder",
  title: "Recorder",
  icon: "circle-dot",
  launch: (ctx) => ctx.launchInProcessApp(RECORDER_WINDOW_ID, RECORDER_SURFACE_ID, createRecorderAppWindow),
};

export default recorderApp;
