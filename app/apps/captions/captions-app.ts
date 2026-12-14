import { GrayImage, type UiFont } from "../../graphics/image";
import { wrapText } from "../../graphics/textwrap";
import { containsRtl, isRtlParagraph } from "../../graphics/rtl-text";
import { getDefaultLargeFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { appleTranslate } from "../../native/apple-translate";
import { googleTranslate } from "../../native/google-translate";
import { voiceControlBridge } from "../../native/voice-control";
import { enumSettingMenuItem, toggleSettingMenuItem, useGoogleTranslate } from "../../ui/dashboard-settings";
import { resolveTranslationModel, streamTranslation } from "../translate/translate-llm";
import { type InputEvent } from "../../ui/gestures";
import { type ContinuousCaptureOptions, type Layer, type LayerContext } from "../../ui/layers";
import { lineStep } from "../../ui/metrics";
import {
  createInProcessWindow,
  YieldAtRootLayer,
  type InProcessAppOptions,
  type InProcessWindow, LISTENING_APP_BACKGROUND_MS } from "../../ui/shell/in-process-window";
import {
  captionLanguageName, captionsAlignmentSetting, captionsProvider, captionsSpokenLanguageSetting, englishLanguageName, guessCaptionLanguage,
  liveTranslateShowOriginalSetting, liveTranslateTargetSetting, spokenLanguageCode, type CaptionLanguage,
} from "./captions-settings";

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
const CAPTION_SHOWN_MS = 7_000;

/** `translated` is final; `streaming` is the translation so far while it arrives. */
type Caption = { original: string; translated: string | null; streaming: string | null; failed: string | null; shownAt: number };
/** Speech still being said is translated again once it has changed by this many characters. */
const LIVE_RETRANSLATE_CHARS = 3;
/** Earlier captions (with their translations) sent along as context. */
const CONTEXT_CAPTIONS = 3;

/** A translation in flight: cancel drops whatever it still delivers. */
type Pending = { cancel: () => void };

/**
 * Translate `text`, reporting the translation as it grows: the assistant's model streams
 * it (as the Translate app does); Google Translate when chosen, or Apple Translation when
 * there is no model, deliver it whole.
 */
function translateText(
  text: string, from: CaptionLanguage | null, to: CaptionLanguage, context: Array<{ source: string; translation: string }>,
  onProgress: (soFar: string) => void, onDone: (translation: string) => void, onError: (message: string) => void,
): Pending {
  let cancelled = false;
  const model = useGoogleTranslate() ? null : resolveTranslationModel();
  if (model) {
    const handle = streamTranslation(model, {
      speech: text,
      context,
      language: from ? englishLanguageName(from) : "",
      target: englishLanguageName(to),
      onProgress: (soFar) => { if (!cancelled && soFar) onProgress(soFar); },
      onDone: (translation) => { if (!cancelled) onDone(translation); },
      onError: (message) => { if (!cancelled) onError(message); },
    });
    return { cancel: () => { cancelled = true; handle.cancel(); } };
  }
  // Apple Translation needs the language it translates from; on Auto, a guess (and nothing to do when it's the target).
  const source = from ?? guessCaptionLanguage(text);
  if (!useGoogleTranslate() && source === to) {
    onDone(text);
    return { cancel: () => { cancelled = true; } };
  }
  void (useGoogleTranslate() ? googleTranslate(text, to, from ?? "") : appleTranslate(text, source, to))
    .then((translation) => { if (!cancelled) onDone(translation); })
    .catch((error) => { if (!cancelled) onError(String((error as Error)?.message ?? error)); });
  return { cancel: () => { cancelled = true; } };
}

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
  /** The translation of what is still being said, and the speech it is of. */
  private liveTranslation = "";
  private liveTranslatedSource = "";
  private livePending: Pending | null = null;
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
          this.cancelLive();
          if (text) this.addCaption(text);
          this.live = "";
          this.liveTranslation = "";
          this.liveTranslatedSource = "";
        } else {
          this.live = text;
          this.translateLive();
        }
        this.requestRender();
      }),
      voiceControlBridge.onStatus((state) => {
        this.status = state.status;
        this.requestRender();
      }),
    );
  }

  /** From the spoken language, or null on Auto (the translator tells; Apple's gets a guess). */
  private languages(): { from: CaptionLanguage | null; to: CaptionLanguage } {
    const spoken = captionsSpokenLanguageSetting.get();
    return { from: spoken === "auto" ? null : spoken, to: liveTranslateTargetSetting.get() };
  }

  private context(): Array<{ source: string; translation: string }> {
    return this.captions.filter((caption) => caption.translated !== null).slice(-CONTEXT_CAPTIONS)
      .map((caption) => ({ source: caption.original, translation: caption.translated! }));
  }

  /** Translate what is still being said, one request at a time, as it grows. */
  private translateLive(): void {
    const text = this.live;
    if (!this.translate || this.livePending || !text) return;
    if (Math.abs(text.length - this.liveTranslatedSource.length) < LIVE_RETRANSLATE_CHARS && this.liveTranslatedSource) return;
    const { from, to } = this.languages();
    if (from === to) {
      this.liveTranslation = text;
      this.liveTranslatedSource = text;
      return;
    }
    const settle = (): void => {
      this.livePending = null;
      this.liveTranslatedSource = text;
      this.requestRender();
      this.translateLive();
    };
    this.livePending = translateText(text, from, to, this.context(),
      (soFar) => { this.liveTranslation = soFar; this.requestRender(); },
      (translation) => { this.liveTranslation = translation; settle(); },
      () => settle());
  }

  private cancelLive(): void {
    this.livePending?.cancel();
    this.livePending = null;
  }

  private addCaption(text: string): void {
    // Until its own translation arrives, the sentence shows what was translated while it was said.
    const caption: Caption = { original: text, translated: null, streaming: this.liveTranslation || null, failed: null, shownAt: Date.now() };
    const context = this.context();
    this.captions = [...this.captions, caption].slice(-KEPT_CAPTIONS);
    this.expireLater();
    if (!this.translate) return;
    const { from, to } = this.languages();
    if (from === to) {
      caption.translated = text;
      return;
    }
    // The translation gets its own time on screen.
    const settle = (): void => { caption.streaming = null; caption.shownAt = Date.now(); this.expireLater(); this.requestRender(); };
    translateText(text, from, to, context,
      (soFar) => { caption.streaming = soFar; caption.shownAt = Date.now(); this.requestRender(); },
      (translation) => { caption.translated = translation; settle(); },
      (message) => { caption.failed = message; settle(); });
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
        if (liveTranslateShowOriginalSetting.get()) push(caption.original, small, ORIGINAL_VALUE);
        push(caption.translated ?? caption.streaming ?? caption.failed ?? "…", large, caption.failed ? STATUS_VALUE : TEXT_VALUE);
      } else {
        push(caption.original, large, TEXT_VALUE);
      }
    }
    if (this.live && this.translate) {
      if (liveTranslateShowOriginalSetting.get()) push(this.live, small, ORIGINAL_VALUE);
      if (this.liveTranslation) push(this.liveTranslation, large, LIVE_VALUE);
    } else if (this.live) {
      push(this.live, large, LIVE_VALUE);
    }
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
    this.cancelLive();
    this.live = "";
    this.liveTranslation = "";
    this.liveTranslatedSource = "";
    this.setCapturing(!this.paused);
    ctx.actions.requestRender();
  }

  clear(): void {
    this.cancelLive();
    this.captions = [];
    this.live = "";
    this.liveTranslation = "";
    this.liveTranslatedSource = "";
  }

  onRemoved(): void {
    this.cancelLive();
    for (const off of this.offs.splice(0)) off();
  }
}

/** Centered, or (Text position: By language) at the side the line's script reads from. */
function drawAligned(image: GrayImage, font: UiFont, x: number, y: number, width: number, text: string, value: number): void {
  const room = Math.max(0, width - font.measureText(text));
  const offset = captionsAlignmentSetting.get() === "center"
    ? Math.round(room / 2)
    : containsRtl(text) && isRtlParagraph(text) ? room : 0;
  image.drawText(font, x + offset, y, text, value);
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
    icon: options.translate ? "languages" : "mic",
    closeable: true,
    actions: options.actions,
    baseLayer: new YieldAtRootLayer(layer),
    keepsScreenOn: () => true,
    menuItems: () => [
      enumSettingMenuItem(captionsSpokenLanguageSetting, { onChange: restart }),
      enumSettingMenuItem(captionsAlignmentSetting, { onChange: () => app.requestRender() }),
      ...(options.translate ? [
        enumSettingMenuItem(liveTranslateTargetSetting, { onChange: () => app.requestRender() }),
        toggleSettingMenuItem(liveTranslateShowOriginalSetting, { onChange: () => app.requestRender() }),
      ] : []),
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
