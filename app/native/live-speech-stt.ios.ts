import { type CloudSttClient, type CloudSttOptions } from "./cloud-stt";
import { ReconnectingSttClient } from "./reconnecting-stt";

declare const FaceclawLiveSpeech: any;

/** How long finish() waits for the last text. */
const LIVE_SPEECH_FINAL_TIMEOUT_MS = 5000;

/**
 * Languages SpeechAnalyzer transcribes on-device (iOS 26); others go to
 * SFSpeechRecognizer (FaceclawLiveSpeech), online where the phone has no
 * on-device model. ISO 639-1.
 */
const SPEECH_ANALYZER_LANGUAGES = new Set(["en", "fr", "de", "es", "it", "pt", "ja", "ko", "zh", "yue"]);

/** SFSpeechRecognizer wants a region: the usual one for each language. */
const SPEECH_LOCALES: Record<string, string> = {
  fa: "fa-IR", ar: "ar-SA", tr: "tr-TR", ru: "ru-RU", hi: "hi-IN", nl: "nl-NL", sv: "sv-SE", pl: "pl-PL",
  uk: "uk-UA", he: "he-IL", id: "id-ID", th: "th-TH", vi: "vi-VN", en: "en-US", fr: "fr-FR", de: "de-DE",
  es: "es-ES", it: "it-IT", pt: "pt-BR", ja: "ja-JP", ko: "ko-KR", zh: "zh-CN",
};

/** Whether continuous capture in `language` needs FaceclawLiveSpeech rather than SpeechAnalyzer. */
export function needsLiveSpeech(language: string): boolean {
  const code = language.trim().toLowerCase();
  return code !== "" && !SPEECH_ANALYZER_LANGUAGES.has(code) && typeof FaceclawLiveSpeech !== "undefined";
}

export function createLiveSpeechClient(options: Omit<CloudSttOptions, "apiKey">, continuous: () => boolean): ReconnectingSttClient {
  return new ReconnectingSttClient(
    (clientOptions) => new LiveSpeechSttClient(clientOptions),
    { ...options, apiKey: "", language: (options.language ?? "").trim() },
    continuous,
    LIVE_SPEECH_FINAL_TIMEOUT_MS,
  );
}

type LiveSpeechEvent = { kind: string; message?: string; text?: string; final?: boolean };

/** Continuous iPhone speech recognition in a given language (FaceclawLiveSpeech.swift). */
export class LiveSpeechSttClient implements CloudSttClient {
  private native: any = null;
  private finishing = false;

  constructor(private readonly options: CloudSttOptions) {}

  start(): void {
    if (this.native) return;
    const native = FaceclawLiveSpeech.new();
    native.eventHandler = (json: string) => {
      if (this.native === native) this.receive(JSON.parse(json) as LiveSpeechEvent);
    };
    this.native = native;
    const language = (this.options.language ?? "").toLowerCase();
    const error = String(native.startWithLocale(SPEECH_LOCALES[language] ?? language) ?? "");
    if (error) {
      this.native = null;
      this.options.onError(error);
      return;
    }
    this.options.onReady?.();
  }

  acceptPcm(pcm: Uint8Array): void {
    if (!this.native || this.finishing || !pcm.length) return;
    const copy = pcm.slice();
    this.native.acceptPcm(NSData.dataWithBytesLength(interop.handleof(copy.buffer), copy.byteLength));
  }

  finish(): void {
    if (!this.native || this.finishing) return;
    this.finishing = true;
    this.native.finish();
  }

  stop(): void {
    const native = this.native;
    this.native = null;
    native?.cancel();
  }

  private receive(event: LiveSpeechEvent): void {
    switch (event.kind) {
      case "status":
        if (event.message) this.options.onStatus(event.message);
        return;
      case "transcript":
        this.options.onTranscript({ text: event.text ?? "", isFinal: Boolean(event.final) });
        return;
      case "error":
        this.options.onError(event.message ?? "Speech recognition failed");
        return;
      default:
        return;
    }
  }
}
