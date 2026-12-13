import { ConversateLayer } from "./conversate";
import { resolveConversateModel } from "./conversate-llm";
import { resolveTranslateProvider } from "../translate/translate-settings";
import { captionsSpokenLanguageSetting, spokenLanguageCode } from "../captions/captions-settings";
import { micTrayIcon } from "../transcribe/transcribe-app";
import { transcriptTimestamp } from "../transcribe/transcribe";
import { voiceControlBridge } from "../../native/voice-control";
import { postBinary } from "../../native/binary-http";
import { type ContinuousCaptureOptions } from "../../ui/layers";
import { enumSettingMenuItem, saveRecordingSetting, toggleSettingMenuItem } from "../../ui/dashboard-settings";
import {
  createInProcessWindow,
  YieldAtRootLayer,
  type InProcessAppOptions,
  type InProcessWindow, LISTENING_APP_BACKGROUND_MS } from "../../ui/shell/in-process-window";
import { shell } from "../../ui/shell/shell";

export const CONVERSATE_WINDOW_ID = "conversate";
export const CONVERSATE_SURFACE_ID = "window:conversate";
const TRAY_ICON_ID = "conversate";

const NO_PROVIDER_PROBLEM =
  "Conversate needs a cloud transcription provider (it hears Farsi, English and French): set up Google (Settings > Services > Google speech & translation), Soniox, OpenAI or a Whisper server.";
const NO_MODEL_PROBLEM = "Conversate needs a language model: set one up in Settings > Assistant.";

export type ConversateAppOptions = InProcessAppOptions & {
  startContinuousVoiceCapture: (options?: ContinuousCaptureOptions) => void;
  stopContinuousVoiceCapture: () => void;
};

/**
 * The Conversate app: listens to a conversation (continuous capture, held while the window is
 * open) and shows help from the assistant's model above the transcript. The screen stays on.
 */
export function createConversateAppWindow(options: ConversateAppOptions): InProcessWindow {
  const stamp = transcriptTimestamp();
  let listening = false;
  const syncTrayIcon = () => shell.setTrayIcon(TRAY_ICON_ID, listening ? micTrayIcon(voiceControlBridge.recording) : null);
  const startCapture = () => {
    const provider = resolveTranslateProvider();
    const problem = !provider ? NO_PROVIDER_PROBLEM : !resolveConversateModel() ? NO_MODEL_PROBLEM : null;
    layer.setProblem(problem);
    listening = Boolean(provider) && !problem;
    if (provider && !problem) {
      options.startContinuousVoiceCapture({
        recordAs: `conversate-${stamp}`,
        transcription: { provider, language: spokenLanguageCode(captionsSpokenLanguageSetting.get()) },
      });
    } else {
      options.stopContinuousVoiceCapture();
    }
    syncTrayIcon();
  };
  const layer = new ConversateLayer(stamp, () => startCapture(), postBinary);
  const app = createInProcessWindow({
    appId: "conversate",
    windowId: CONVERSATE_WINDOW_ID,
    closeAfterBackgroundMs: LISTENING_APP_BACKGROUND_MS,
    title: "Conversate",
    iconLetter: "Cv",
    icon: "message-circle",
    closeable: true,
    // A conversation is watched, not touched: the screen stays on while it listens.
    keepsScreenOn: () => listening,
    actions: options.actions,
    baseLayer: new YieldAtRootLayer(layer),
    menuItems: () => [
      { label: "Ask now", onSelect: (ctx) => { ctx.stack.pop(); layer.askForHelp(); } },
      { label: "Save transcript", onSelect: (ctx) => { ctx.stack.pop(); layer.save(); } },
      enumSettingMenuItem(captionsSpokenLanguageSetting, { onChange: startCapture }),
      toggleSettingMenuItem(saveRecordingSetting),
    ],
    submitFrame: options.submitFrame,
    setSurfaceVisible: options.setSurfaceVisible,
    removeSurface: options.removeSurface,
    onClosed: () => {
      layer.onRemoved();
      unsubscribeRecording();
      options.stopContinuousVoiceCapture();
      shell.setTrayIcon(TRAY_ICON_ID, null);
      options.onClosed();
    },
  });
  layer.start(app.requestRender, () => shell.isWindowVisible(CONVERSATE_WINDOW_ID));
  const unsubscribeRecording = voiceControlBridge.onRecordingChange(() => {
    syncTrayIcon();
    app.requestRender();
  });
  startCapture();
  return app;
}
