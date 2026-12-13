import { encodeBase64, type CloudSttOptions } from "./cloud-stt";
import { allowedLanguages, nativeHttp, WhisperAuthError, WhisperServerSttClient, type Segment, type WhisperHttp } from "./whisper-server-stt";

/**
 * Google Cloud Speech-to-Text for the glasses' microphone. Google's streaming API needs
 * gRPC and a service account; its REST "recognize" takes an API key and up to a minute of
 * audio, so this sends speech in pieces the way the Whisper server client does (it reuses
 * that client's cutting at pauses, provisional passes and in-order finals) and asks Google
 * for each piece. English and Farsi by default: Google picks between the languages given.
 */

const RECOGNIZE_URL = "https://speech.googleapis.com/v1p1beta1/speech:recognize";
const SAMPLE_RATE = 16_000;
const REQUEST_TIMEOUT_MS = 12_000;
/** As the Whisper server's: two tries and a pause, plus slack. */
export const GOOGLE_STT_FINAL_TIMEOUT_MS = REQUEST_TIMEOUT_MS * 2 + 2750;
/** Google's codes for the short ones the language settings use. */
const LOCALES: Record<string, string> = { en: "en-US", fa: "fa-IR", fr: "fr-FR", de: "de-DE", es: "es-ES", ar: "ar-SA", tr: "tr-TR", it: "it-IT" };
/** With no language set: the user's two. */
const DEFAULT_LANGUAGES = ["en", "fa"];
/** Google takes at most this many alternative languages. */
const MAX_ALTERNATIVES = 3;

export function googleLocale(code: string): string {
  return LOCALES[code] ?? code;
}

/** The request body for a piece of 16 kHz PCM. */
export function recognizeBody(pcmBase64: string, languageSetting: string): object {
  const codes = allowedLanguages(languageSetting).codes;
  const languages = (codes.length ? codes : DEFAULT_LANGUAGES).map(googleLocale);
  return {
    config: {
      encoding: "LINEAR16",
      sampleRateHertz: SAMPLE_RATE,
      languageCode: languages[0],
      ...(languages.length > 1 ? { alternativeLanguageCodes: languages.slice(1, 1 + MAX_ALTERNATIVES) } : {}),
      enableAutomaticPunctuation: true,
    },
    audio: { content: pcmBase64 },
  };
}

/** The transcript of a recognize response (its results joined). */
export function parseRecognize(body: string): string {
  try {
    const results: any[] = JSON.parse(body)?.results ?? [];
    return results.map((result) => String(result?.alternatives?.[0]?.transcript ?? "").trim()).filter(Boolean).join(" ");
  } catch {
    return "";
  }
}

export class GoogleSttClient extends WhisperServerSttClient {
  constructor(options: CloudSttOptions, private readonly languages: string, http: WhisperHttp = nativeHttp) {
    super(options, { baseUrl: "https://speech.googleapis.com", model: "google", language: languages }, http);
  }

  override start(): void {
    if (this.closed || this.ready) return;
    if (!this.options.apiKey.trim()) {
      this.options.onError("No Google key set (Settings > Services > Google speech & translation).");
      return;
    }
    // Nothing to open: every piece is its own request.
    this.ready = true;
    this.options.onStatus("Listening (Google)...");
    this.options.onReady?.();
  }

  protected override async transcribe(segment: Segment, bytes: number, timeoutMs: number): Promise<string> {
    const pcm = new Uint8Array(bytes);
    let at = 0;
    for (const chunk of segment.chunks) {
      if (at >= bytes) break;
      const part = chunk.subarray(0, bytes - at);
      pcm.set(part, at);
      at += part.length;
    }
    const json = JSON.stringify(recognizeBody(encodeBase64(pcm.subarray(0, at)), this.languages));
    // All ASCII (base64 and language codes): one byte per character.
    const body = Uint8Array.from(json, (ch) => ch.charCodeAt(0)).buffer as ArrayBuffer;
    const response = await this.http({
      url: RECOGNIZE_URL,
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": this.options.apiKey.trim() },
      body,
      timeoutMs: Math.min(timeoutMs, REQUEST_TIMEOUT_MS),
    });
    // 400 too: Google answers a bad key with 400 API_KEY_INVALID, which retrying won't fix.
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      let message = "";
      try { message = String(JSON.parse(response.text)?.error?.message ?? ""); } catch { /* plain text */ }
      throw new WhisperAuthError(`Google refused the key for speech${message ? `: ${message.split("\n")[0]}` : " (turn on Cloud Speech-to-Text API for it)"}`);
    }
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`Google speech: HTTP ${response.status}: ${response.text.slice(0, 200)}`);
    }
    return parseRecognize(response.text);
  }
}

