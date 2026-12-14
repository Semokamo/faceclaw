import { type AppDefinition } from "../app-definition";
import { CAPTIONS_WINDOW_ID, createCaptionsAppWindow, LIVE_TRANSLATE_WINDOW_ID } from "./captions-app";

const app = (appId: string, title: string, windowId: string, translate: boolean): AppDefinition => ({
  appId,
  title,
  // Captions took over from Transcribe, and has its icon.
  icon: translate ? "languages" : "mic",
  launch: (ctx) =>
    ctx.launchInProcessApp(windowId, `window:${windowId}`, (options) =>
      createCaptionsAppWindow({
        ...options,
        translate,
        startContinuousVoiceCapture: (capture) => void options.actions.startContinuousVoiceCapture(appId, capture),
        stopContinuousVoiceCapture: () => void options.actions.stopContinuousVoiceCapture(appId),
      }),
    ),
});

export const captionsApp = app("captions", "Captions", CAPTIONS_WINDOW_ID, false);
export const liveTranslateApp = app("live-translate", "Live Translate", LIVE_TRANSLATE_WINDOW_ID, true);
