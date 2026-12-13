import { type AppDefinition } from "../app-definition";
import { createConversateAppWindow, CONVERSATE_SURFACE_ID, CONVERSATE_WINDOW_ID } from "./conversate-app";

const conversateApp: AppDefinition = {
  appId: "conversate",
  title: "Conversate",
  icon: "message-circle",
  launch: (ctx) =>
    ctx.launchInProcessApp(CONVERSATE_WINDOW_ID, CONVERSATE_SURFACE_ID, (options) =>
      createConversateAppWindow({
        ...options,
        startContinuousVoiceCapture: (capture) => void options.actions.startContinuousVoiceCapture("conversate", capture),
        stopContinuousVoiceCapture: () => void options.actions.stopContinuousVoiceCapture("conversate"),
      }),
    ),
};

export default conversateApp;
