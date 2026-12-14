import { GrayImage, type UiFont } from "../../graphics/image";
import { wrapText } from "../../graphics/textwrap";
import { getDefaultLargeFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { appleTranslate } from "../../native/apple-translate";
import { googleTranslate } from "../../native/google-translate";
import { voiceControlBridge } from "../../native/voice-control";
import { enumSettingMenuItem, useGoogleTranslate } from "../../ui/dashboard-settings";
import { type InputEvent } from "../../ui/gestures";
import { type ContinuousCaptureOptions, type Layer, type LayerContext } from "../../ui/layers";
import { lineStep } from "../../ui/metrics";
import {
  createInProcessWindow,
  YieldAtRootLayer,
  type InProcessAppOptions,
  type InProcessWindow, LISTENING_APP_BACKGROUND_MS } from "../../ui/shell/in-process-window";
import { captionLanguageName, captionsProvider, captionsSpokenLanguageSetting, guessCaptionLanguage, liveTranslateTargetSetting, spokenLanguageCode } from "./captions-settings";

export const CAPTIONS_WINDOW_ID = "captions";
export const LIVE_TRANSLATE_WINDOW_ID = "live-translate";

const TEXT_VALUE = 235;
const LIVE_VALUE = 150;
const ORIGINAL_VALUE = 120;
const STATUS_VALUE = 110;
/** Lines kept per caption, and captions kept (older ones scroll away). */
const KEPT_CAPTIONS = 30;
const CAPTION_GAP = 6;
/** A caption leaves the screen this long after it was said (or translated). */
const CAPTION_SHOWN_MS = 5_000;

type Caption = { original: string; translated: string | null; failed: string | null; shownAt: number };

export type CaptionsAppOptions = InProcessAppOptions & {
  startContinuousVoiceCapture: (options: ContinuousCaptureOptions) => void;
  stopContinuousVoiceCapture: () => void;
  /** Translate each finished sentence with Apple Translation. */
  translate: boolean;
};

/**
 * Live captions of what is heard by the glasses' microphone (the phone's when
 * no glasses are connected), with the iPhone's speech recognition, in the
 * chosen language; Live Translate also shows each finished sentence
 * translated on the phone. Newest at the bottom; a tap pauses and resumes.
 */
class CaptionsLayer implements Layer {
  private captions: Caption[] = [];
  private live = "";
  private status = "Starting...";
  private paused = false;
  private readonly offs: Array<() => void> = [];

  constructor(
    private readonly translate: boolean,
    private readonly requestRender: () => void,
    private readonly setCapturing: (on: boolean) => void,
  ) {
    this.offs.push(
      voiceControlBridge.onTranscript((event) => {
        if (this.paused) return;
        const text = event.text.trim();
        if (event.isFinal) {
          if (text) this.addCaption(text);
          this.live = "";
        } else {
          this.live = text;
        }
        this.requestRender();
      }),
      voiceControlBridge.onStatus((state) => {
        this.status = state.status;
        this.requestRender();
      }),
    );
  }

  private addCaption(text: string): void {
    const caption: Caption = { original: text, translated: null, failed: null, shownAt: Date.now() };
    this.captions = [...this.captions, caption].slice(-KEPT_CAPTIONS);
    this.expireLater();
    if (!this.translate) return;
    const spoken = captionsSpokenLanguageSetting.get();
    const from = spoken === "auto" ? guessCaptionLanguage(text) : spoken;
    const to = liveTranslateTargetSetting.get();
    if (from === to) {
      caption.translated = text;
      return;
    }
    void (useGoogleTranslate() ? googleTranslate(text, to, from) : appleTranslate(text, from, to))
      .then((translated) => { caption.translated = translated; })
      .catch((error) => { caption.failed = String((error as Error)?.message ?? error); })
      // The translation gets its own time on screen.
      .then(() => { caption.shownAt = Date.now(); this.expireLater(); })
      .finally(() => this.requestRender());
  }

  /** Repaint once the newest caption's time is up, which drops it. */
  private expireLater(): void {
    setTimeout(() => this.requestRender(), CAPTION_SHOWN_MS + 50);
  }

  /** "English" or "فارسی → English", and whether it is paused. */
  private title(): string {
    const spoken = captionLanguageName(captionsSpokenLanguageSetting.get());
    const languages = this.translate ? `${spoken} → ${captionLanguageName(liveTranslateTargetSetting.get())}` : spoken;
    return this.paused ? `${languages} · Paused (tap to resume)` : `${languages} · ${this.status}`;
  }

  paint(ctx: LayerContext): GrayImage {
    const { width, height, padding } = ctx.stack.getBaseSize();
    const image = new GrayImage(width, height, 0);
    const large = getDefaultLargeFont();
    const small = getDefaultSmallFont();
    const x = padding.left;
    const areaWidth = width - padding.left - padding.right;
    drawAligned(image, small, x, padding.top, areaWidth, this.title(), STATUS_VALUE);
    const top = padding.top + lineStep(small) + CAPTION_GAP;
    // Lines from the newest back, then drawn top-down.
    const lines: Array<{ text: string; font: UiFont; value: number }> = [];
    const push = (text: string, font: UiFont, value: number): void => {
      for (const line of text.split("\n").flatMap((part) => wrapText(font, part, areaWidth))) lines.push({ text: line, font, value });
    };
    const now = Date.now();
    for (const caption of this.captions) {
      if (now - caption.shownAt > CAPTION_SHOWN_MS) continue;
      if (this.translate) {
        push(caption.original, small, ORIGINAL_VALUE);
        push(caption.translated ?? caption.failed ?? "…", large, caption.failed ? STATUS_VALUE : TEXT_VALUE);
      } else {
        push(caption.original, large, TEXT_VALUE);
      }
    }
    if (this.live) push(this.live, large, LIVE_VALUE);
    let y = height - padding.bottom;
    for (let index = lines.length - 1; index >= 0; index--) {
      const line = lines[index]!;
      const step = lineStep(line.font);
      if (y - step < top) break;
      y -= step;
      drawAligned(image, line.font, x, y, areaWidth, line.text, line.value);
    }
    return image;
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    if (event.type !== "click") return;
    this.paused = !this.paused;
    this.live = "";
    this.setCapturing(!this.paused);
    ctx.actions.requestRender();
  }

  clear(): void {
    this.captions = [];
    this.live = "";
  }

  onRemoved(): void {
    for (const off of this.offs.splice(0)) off();
  }
}

/** Centered, whatever the script's direction. */
function drawAligned(image: GrayImage, font: UiFont, x: number, y: number, width: number, text: string, value: number): void {
  image.drawText(font, x + Math.max(0, Math.round((width - font.measureText(text)) / 2)), y, text, value);
}

export function createCaptionsAppWindow(options: CaptionsAppOptions): InProcessWindow {
  const windowId = options.translate ? LIVE_TRANSLATE_WINDOW_ID : CAPTIONS_WINDOW_ID;
  const startCapture = (): void => {
    // The cloud or Whisper server provider when one is set up (Farsi, auto-detect), else the iPhone's.
    options.startContinuousVoiceCapture({
      transcription: { provider: captionsProvider(), language: spokenLanguageCode(captionsSpokenLanguageSetting.get()) },
    });
  };
  const restart = (): void => {
    options.stopContinuousVoiceCapture();
    layer.clear();
    startCapture();
  };
  // The voice bridge reports its status as soon as the layer subscribes, before the
  // window exists: renders wait for it.
  let render = (): void => {};
  const layer = new CaptionsLayer(options.translate, () => render(), (on) => {
    if (on) startCapture();
    else options.stopContinuousVoiceCapture();
  });
  const app = createInProcessWindow({
    // Leaving Captions for good stops the microphone.
    closeAfterBackgroundMs: LISTENING_APP_BACKGROUND_MS,
    appId: windowId,
    windowId,
    title: options.translate ? "Live Translate" : "Captions",
    iconLetter: options.translate ? "LT" : "CC",
    icon: options.translate ? "languages" : "message-circle",
    closeable: true,
    actions: options.actions,
    baseLayer: new YieldAtRootLayer(layer),
    keepsScreenOn: () => true,
    menuItems: () => [
      enumSettingMenuItem(captionsSpokenLanguageSetting, { onChange: restart }),
      ...(options.translate ? [enumSettingMenuItem(liveTranslateTargetSetting, { onChange: () => app.requestRender() })] : []),
      { label: "Clear", onSelect: (ctx) => { ctx.stack.pop(); layer.clear(); app.requestRender(); } },
    ],
    submitFrame: options.submitFrame,
    setSurfaceVisible: options.setSurfaceVisible,
    removeSurface: options.removeSurface,
    onClosed: () => {
      layer.onRemoved();
      options.stopContinuousVoiceCapture();
      options.onClosed();
    },
  });
  render = () => app.requestRender();
  startCapture();
  return app;
}
