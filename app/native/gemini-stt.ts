import { CLOUD_STT_SAMPLE_RATE, encodeBase64, type CloudSttClient, type CloudSttOptions } from "./cloud-stt";
import { openSocket, type SocketConnection } from "./socket";

/**
 * Google's Gemini Transcribe Live (gemini-transcribe-live-1) over the Gemini Live API's
 * WebSocket: streaming speech-to-text, partial text while you speak and a final piece at
 * each pause. https://aistudio.google.com/docs/live-api/live-transcribe
 *
 * The key is a Gemini API key (Google AI Studio), or a Google Cloud key with the Gemini
 * API turned on; it rides in the URL's `key` parameter as Google's quickstart does, over
 * TLS straight to Google. A session lasts at most 10 minutes: the close is reported as a
 * disconnect, and ReconnectingSttClient opens the next one.
 */

const WS_URL = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const MODEL = "models/gemini-transcribe-live-1";
const MIME_TYPE = `audio/pcm;rate=${CLOUD_STT_SAMPLE_RATE}`;
/** Audio is sent in pieces of about 100 ms, as Google suggests. */
const CHUNK_BYTES = CLOUD_STT_SAMPLE_RATE * 2 / 10;
/** After push-to-talk ends, the last final is waited for at most this long. */
const FINAL_WAIT_MS = 4000;
/** Once a final has come after the end, this much quiet means it was the last. */
const FINAL_SETTLE_MS = 600;
/** Google's codes for the short ones the language settings use. */
const LOCALES: Record<string, string> = { en: "en-US", fa: "fa-IR", fr: "fr-FR", de: "de-DE", es: "es-ES", ar: "ar-SA", tr: "tr-TR", it: "it-IT" };
/** Close codes for a refused request: 1007 (invalid argument, as for a bad key) and 1008 (policy). */
const REFUSED_CLOSE_CODES = new Set([1007, 1008]);
/** With no language set: English and Farsi (Gemini still recognizes others, and code-switching). */
const DEFAULT_LANGUAGES = ["en", "fa"];

/** The setup message: the model, text out, and the languages to expect. */
export function geminiSetup(language: string): object {
  const codes = language.toLowerCase().split(/[\s,]+/).filter(Boolean);
  return {
    setup: {
      model: MODEL,
      generationConfig: { responseModalities: ["TEXT"] },
      inputAudioTranscription: { languageCodes: (codes.length ? codes : DEFAULT_LANGUAGES).map((code) => LOCALES[code] ?? code) },
    },
  };
}

/** A server message's transcript: partial (interim) or final text, or null. */
export function geminiTranscript(message: any): { text: string; final: boolean } | null {
  const content = message?.serverContent;
  const final = content?.inputTranscription?.text;
  if (typeof final === "string") return { text: final, final: true };
  const interim = content?.interimInputTranscription?.text;
  if (typeof interim === "string") return { text: interim, final: false };
  return null;
}

export class GeminiSttClient implements CloudSttClient {
  private ws: SocketConnection | null = null;
  /** Set up and accepting audio. */
  private ready = false;
  /** The session was set up at some point (a later close is a drop, worth reconnecting). */
  private wasReady = false;
  private closed = false;
  private readonly pending: Uint8Array[] = [];
  private buffered = new Uint8Array(0);
  private finishing = false;
  private finishTimer: ReturnType<typeof setTimeout> | null = null;
  /** Finals since the last delivered utterance end (push-to-talk joins them). */
  private utterance = "";
  private interim = "";

  constructor(private readonly options: CloudSttOptions) {}

  start(): void {
    if (this.closed || this.ws) return;
    try {
      this.ws = openSocket(`${WS_URL}?key=${encodeURIComponent(this.options.apiKey.trim())}`, {
        onOpen: () => {
          if (this.closed) return;
          this.sendJson(geminiSetup(this.options.language ?? ""));
          this.options.onStatus("Connecting to Gemini...");
        },
        onTextMessage: (text: string) => { if (!this.closed) this.handle(String(text)); },
        onClosed: (code: number, reason: string) => {
          if (this.closed) return;
          this.ready = false;
          // 1007/1008: the request or key was refused (a bad key, the Gemini API not on for it,
          // an unknown model). Trying again won't help: stop and say why.
          // So is any close before the session was set up (e.g. 1011 "prepayment credits are depleted").
          if (REFUSED_CLOSE_CODES.has(Number(code)) || !this.wasReady) this.options.onError(`Gemini: ${String(reason || "refused (is the Generative Language API on for the key?)")}`);
          else this.options.onDisconnected?.(`Gemini session ended${reason ? `: ${String(reason)}` : ""}.`);
        },
        onFailure: (message: string) => {
          if (!this.closed) this.options.onDisconnected?.(`Gemini connection failed: ${String(message)}`);
        },
      });
      this.options.onStatus("Connecting to Gemini...");
    } catch (error) {
      this.options.onDisconnected?.(`Gemini connection failed: ${String((error as Error)?.message ?? error)}`);
    }
  }

  acceptPcm(pcm: Uint8Array): void {
    if (this.closed || !pcm.length || this.finishing) return;
    if (!this.ready) {
      this.pending.push(pcm.slice());
      return;
    }
    this.queue(pcm);
  }

  /** Continuous capture's pause: Gemini finds pauses itself, so nothing to do. */
  commitSegment(): void {}

  /** End of push-to-talk: end the audio stream, then deliver everything heard as one final. */
  finish(): void {
    if (this.closed || this.finishing) return;
    this.finishing = true;
    if (this.ready) this.endAudio();
    this.finishTimer = setTimeout(() => this.deliverFinal(), FINAL_WAIT_MS);
  }

  stop(): void {
    this.closed = true;
    this.ready = false;
    if (this.finishTimer !== null) clearTimeout(this.finishTimer);
    this.finishTimer = null;
    this.pending.length = 0;
    try { this.ws?.close(1000, "bye"); } catch { /* already closed */ }
    this.ws = null;
  }

  private handle(text: string): void {
    let message: any;
    try { message = JSON.parse(text); } catch { return; }
    if (message?.error) {
      this.options.onError(`Gemini: ${String(message.error.message ?? message.error.status ?? "error")}`);
      return;
    }
    if (message?.setupComplete !== undefined) {
      this.ready = true;
      this.wasReady = true;
      for (const pcm of this.pending.splice(0)) this.queue(pcm);
      if (this.finishing) this.endAudio();
      this.options.onStatus("Listening (Gemini)...");
      this.options.onReady?.();
      return;
    }
    const transcript = geminiTranscript(message);
    if (!transcript) return;
    if (!transcript.final) {
      this.interim = transcript.text;
      this.options.onTranscript({ text: joined(this.utterance, this.interim), isFinal: false });
      return;
    }
    this.interim = "";
    if (this.finishing) {
      // Push-to-talk: gather the pieces; the stream's end delivers them.
      this.utterance = joined(this.utterance, transcript.text);
      this.options.onTranscript({ text: this.utterance, isFinal: false });
      if (this.finishTimer !== null) clearTimeout(this.finishTimer);
      this.finishTimer = setTimeout(() => this.deliverFinal(), FINAL_SETTLE_MS);
      return;
    }
    // Continuous capture: each piece Gemini closes at a pause is final on its own.
    if (transcript.text.trim()) this.options.onTranscript({ text: transcript.text.trim(), isFinal: true, paragraphBreakAfter: true });
  }

  private deliverFinal(): void {
    this.finishTimer = null;
    if (this.closed) return;
    this.options.onTranscript({ text: joined(this.utterance, this.interim), isFinal: true });
    this.stop();
  }

  private queue(pcm: Uint8Array): void {
    const next = new Uint8Array(this.buffered.length + pcm.length);
    next.set(this.buffered);
    next.set(pcm, this.buffered.length);
    this.buffered = next;
    while (this.buffered.length >= CHUNK_BYTES) {
      this.sendAudio(this.buffered.subarray(0, CHUNK_BYTES));
      this.buffered = this.buffered.slice(CHUNK_BYTES);
    }
  }

  private endAudio(): void {
    if (this.buffered.length) this.sendAudio(this.buffered);
    this.buffered = new Uint8Array(0);
    this.sendJson({ realtimeInput: { audioStreamEnd: true } });
  }

  private sendAudio(pcm: Uint8Array): void {
    this.sendJson({ realtimeInput: { audio: { data: encodeBase64(pcm), mimeType: MIME_TYPE } } });
  }

  private sendJson(message: object): void {
    try {
      if (this.ws?.sendText(JSON.stringify(message)) === false) this.options.onDisconnected?.("Gemini send failed.");
    } catch (error) {
      this.options.onDisconnected?.(`Gemini send failed: ${String(error)}`);
    }
  }
}

function joined(a: string, b: string): string {
  return [a.trim(), b.trim()].filter(Boolean).join(" ");
}
