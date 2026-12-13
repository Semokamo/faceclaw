/**
 * Who said what, for Conversate's saved transcript: the conversation's audio goes to Google's
 * Gemini Transcribe 1 (batch, not live) in pieces, which labels each word with a speaker.
 *
 * Google labels speakers per request ("spk:0" is just the first voice in that piece), and
 * diarizes at most PIECE_MS of audio, so pieces overlap by OVERLAP_MS: words heard in both
 * pieces tie a piece's labels to the conversation's speakers so far. The wearer is the
 * loudest voice (the microphones are on their face) and is called "Me".
 *
 * https://aistudio.google.com/docs/transcribe
 */

/** Google diarizes up to 15 minutes in one request; a little less leaves room. */
export const PIECE_MS = 14 * 60_000;
/** Each piece starts this long before the previous one ended. */
export const OVERLAP_MS = 60_000;
const SAMPLE_RATE = 16_000;
const BYTES_PER_MS = SAMPLE_RATE * 2 / 1000;
const UPLOAD_URL = "https://generativelanguage.googleapis.com/upload/v1beta/files";
const INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const MODEL = "gemini-transcribe-1";
const REQUEST_TIMEOUT_MS = 5 * 60_000;
/** Words in both pieces are the same word when they start this close together. */
const SAME_WORD_MS = 1_500;
/** The wearer's voice is at least this much louder (RMS) than the next speaker's. */
const WEARER_LOUDER = 1.4;
const MULTIPART_BOUNDARY = "faceclaw-conversate";

/** One word as Google labelled it, its time from the conversation's start. */
export type SpeakerWord = { text: string; speaker: string; startMs: number; endMs: number };
/** Consecutive words of one speaker. */
export type Utterance = { speaker: string; startMs: number; text: string };

export type PostBinary = (url: string, body: ArrayBuffer, headers: Record<string, string>, timeoutMs: number) => Promise<{ status: number; text: string }>;

/** "1.250s" → 1250. */
export function offsetMs(value: unknown): number {
  const seconds = Number.parseFloat(String(value ?? "").replace(/s$/, ""));
  return Number.isFinite(seconds) ? Math.round(seconds * 1000) : 0;
}

/** The word_info annotations of an interactions response, times relative to its audio. */
export function parseWords(response: any): SpeakerWord[] {
  const words: SpeakerWord[] = [];
  for (const step of Array.isArray(response?.steps) ? response.steps : []) {
    for (const content of Array.isArray(step?.content) ? step.content : []) {
      for (const note of Array.isArray(content?.annotations) ? content.annotations : []) {
        if (note?.type !== "word_info" || typeof note.text !== "string") continue;
        words.push({ text: note.text, speaker: String(note.speaker ?? "spk:0"), startMs: offsetMs(note.start_offset), endMs: offsetMs(note.end_offset) });
      }
    }
  }
  return words;
}

function normalized(word: string): string {
  return word.toLowerCase().replace(/[\s.,!?;:"'()«»؟،…-]/g, "");
}

/**
 * How a piece's own labels map onto the conversation's speakers: by the words both pieces
 * heard in their overlap (each label goes to the speaker it shares most words with), and
 * new speakers for the rest. `known` is every word so far, labelled with the conversation's
 * speakers; `piece` is the new piece's words with times already from the conversation's start.
 */
export function matchSpeakers(known: readonly SpeakerWord[], piece: readonly SpeakerWord[], overlapEndMs: number, nextId: () => string): Map<string, string> {
  const votes = new Map<string, Map<string, number>>();
  for (const word of piece) {
    if (word.startMs > overlapEndMs) break;
    const key = normalized(word.text);
    if (!key) continue;
    const twin = known.find((other) => normalized(other.text) === key && Math.abs(other.startMs - word.startMs) <= SAME_WORD_MS);
    if (!twin) continue;
    const tally = votes.get(word.speaker) ?? new Map<string, number>();
    tally.set(twin.speaker, (tally.get(twin.speaker) ?? 0) + 1);
    votes.set(word.speaker, tally);
  }
  const mapping = new Map<string, string>();
  const taken = new Set<string>();
  // Strongest ties first, so two labels never claim the same speaker.
  const pairs = [...votes].flatMap(([local, tally]) => [...tally].map(([global, count]) => ({ local, global, count })));
  pairs.sort((a, b) => b.count - a.count);
  for (const { local, global } of pairs) {
    if (mapping.has(local) || taken.has(global)) continue;
    mapping.set(local, global);
    taken.add(global);
  }
  for (const word of piece) if (!mapping.has(word.speaker)) mapping.set(word.speaker, nextId());
  return mapping;
}

/** Consecutive words of one speaker as one utterance. */
export function utterances(words: readonly SpeakerWord[], names: ReadonlyMap<string, string>): Utterance[] {
  const out: Utterance[] = [];
  for (const word of words) {
    const speaker = names.get(word.speaker) ?? word.speaker;
    const last = out[out.length - 1];
    if (last && last.speaker === speaker) last.text += ` ${word.text}`;
    else out.push({ speaker, startMs: word.startMs, text: word.text });
  }
  return out;
}

/** RMS level of 16-bit PCM between two times (relative to `pcm`'s start). */
function level(pcm: Uint8Array, fromMs: number, toMs: number): number {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const from = Math.max(0, Math.floor(fromMs * BYTES_PER_MS) & ~1);
  const to = Math.min(pcm.byteLength - 1, Math.floor(toMs * BYTES_PER_MS) & ~1);
  let sum = 0;
  let count = 0;
  for (let i = from; i + 1 < to; i += 2) {
    const sample = view.getInt16(i, true);
    sum += sample * sample;
    count++;
  }
  return count ? Math.sqrt(sum / count) : 0;
}

/** A WAV file around 16 kHz mono 16-bit PCM. */
export function wavFile(pcm: Uint8Array): Uint8Array {
  const out = new Uint8Array(44 + pcm.byteLength);
  const view = new DataView(out.buffer);
  const text = (at: number, value: string) => { for (let i = 0; i < value.length; i++) out[at + i] = value.charCodeAt(i); };
  text(0, "RIFF"); view.setUint32(4, 36 + pcm.byteLength, true); text(8, "WAVE");
  text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true); view.setUint32(28, SAMPLE_RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, "data"); view.setUint32(40, pcm.byteLength, true);
  out.set(pcm, 44);
  return out;
}

function ascii(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.byteLength; }
  return out;
}

function toBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function googleError(text: string): string {
  try { return String(JSON.parse(text)?.error?.message ?? text).slice(0, 200); } catch { return text.slice(0, 200); }
}

/** Upload a WAV to Gemini's Files API, then ask Gemini Transcribe 1 for words with speakers. */
export async function diarize(pcm: Uint8Array, key: string, post: PostBinary): Promise<SpeakerWord[]> {
  const metadata = JSON.stringify({ file: { display_name: "conversate" } });
  const body = concat([
    ascii(`--${MULTIPART_BOUNDARY}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${MULTIPART_BOUNDARY}\r\nContent-Type: audio/wav\r\n\r\n`),
    wavFile(pcm),
    ascii(`\r\n--${MULTIPART_BOUNDARY}--\r\n`),
  ]);
  const upload = await post(UPLOAD_URL, toBuffer(body), {
    "x-goog-api-key": key, "X-Goog-Upload-Protocol": "multipart", "Content-Type": `multipart/related; boundary=${MULTIPART_BOUNDARY}`,
  }, REQUEST_TIMEOUT_MS);
  if (upload.status < 200 || upload.status >= 300) throw new Error(`upload: ${googleError(upload.text)}`);
  const uri = String(JSON.parse(upload.text)?.file?.uri ?? "");
  if (!uri) throw new Error("upload: no file");
  const request = {
    model: MODEL,
    input: [{ type: "audio", uri, mime_type: "audio/wav" }],
    generation_config: { transcription_config: { mode: { type: "verbatim", timestamp_granularities: ["word"], diarization_mode: "speaker" }, language_codes: [] } },
  };
  const answer = await post(INTERACTIONS_URL, toBuffer(ascii(JSON.stringify(request))), { "x-goog-api-key": key, "Content-Type": "application/json" }, REQUEST_TIMEOUT_MS);
  if (answer.status < 200 || answer.status >= 300) throw new Error(googleError(answer.text));
  return parseWords(JSON.parse(answer.text));
}

/**
 * Collects the conversation's audio and labels it piece by piece in the background. Feed it
 * PCM as it arrives; finish() sends the last piece and resolves to the labelled utterances.
 */
export class SpeakerPass {
  private piece: Uint8Array[] = [];
  private pieceBytes = 0;
  /** When the piece being collected starts, from the conversation's start. */
  private pieceStartMs = 0;
  private readonly words: SpeakerWord[] = [];
  /** Loudness per speaker: sum and count of word levels. */
  private readonly loudness = new Map<string, { sum: number; count: number }>();
  private queue: Promise<void> = Promise.resolve();
  private speakers = 0;
  /** Why the last piece failed, or "". */
  problem = "";
  /** Pieces sent and not answered yet. */
  pending = 0;

  constructor(private readonly key: () => string, private readonly post: PostBinary, private readonly onChange: () => void = () => {}) {}

  accept(pcm: Uint8Array): void {
    this.piece.push(pcm.slice());
    this.pieceBytes += pcm.byteLength;
    if (this.pieceBytes >= PIECE_MS * BYTES_PER_MS) this.sendPiece(false);
  }

  /** Send what's left and wait for every piece; the labelled conversation. */
  async finish(): Promise<Utterance[]> {
    if (this.pieceBytes > 0) this.sendPiece(true);
    await this.queue;
    return utterances(this.words, this.names());
  }

  /** "Me" for the loudest speaker (when clearly loudest), "Speaker 1, 2..." for the rest. */
  names(): Map<string, string> {
    const average = [...this.loudness].map(([id, { sum, count }]) => ({ id, level: count ? sum / count : 0 })).sort((a, b) => b.level - a.level);
    const names = new Map<string, string>();
    const wearer = average.length && (average.length === 1 || average[0]!.level >= WEARER_LOUDER * average[1]!.level) ? average[0]!.id : null;
    let n = 1;
    for (const { id } of [...average].sort((a, b) => Number(a.id) - Number(b.id))) names.set(id, id === wearer ? "Me" : `Speaker ${n++}`);
    return names;
  }

  private sendPiece(last: boolean): void {
    const pcm = concat(this.piece);
    const startMs = this.pieceStartMs;
    // The next piece begins OVERLAP_MS before this one ends.
    const keepBytes = last ? 0 : Math.min(pcm.byteLength, Math.floor(OVERLAP_MS * BYTES_PER_MS) & ~1);
    this.piece = keepBytes ? [pcm.slice(pcm.byteLength - keepBytes)] : [];
    this.pieceBytes = keepBytes;
    this.pieceStartMs = startMs + (pcm.byteLength - keepBytes) / BYTES_PER_MS;
    this.pending++;
    this.queue = this.queue.then(async () => {
      try {
        const local = (await diarize(pcm, this.key(), this.post)).map((word) => ({ ...word, startMs: word.startMs + startMs, endMs: word.endMs + startMs }));
        this.addPiece(local, startMs, pcm);
        this.problem = "";
      } catch (error) {
        this.problem = `Speakers: ${String((error as Error)?.message ?? error)}`;
      } finally {
        this.pending--;
        this.onChange();
      }
    });
  }

  private addPiece(local: SpeakerWord[], startMs: number, pcm: Uint8Array): void {
    // The overlap is what the previous piece already covered.
    const overlapEndMs = this.words.length ? this.words[this.words.length - 1]!.endMs : -Infinity;
    const mapping = matchSpeakers(this.words, local, overlapEndMs, () => String(this.speakers++));
    for (const word of local) {
      const speaker = mapping.get(word.speaker)!;
      const loud = this.loudness.get(speaker) ?? { sum: 0, count: 0 };
      loud.sum += level(pcm, word.startMs - startMs, word.endMs - startMs);
      loud.count++;
      this.loudness.set(speaker, loud);
      // Words the previous piece already has stay as they were.
      if (word.startMs <= overlapEndMs) continue;
      this.words.push({ ...word, speaker });
    }
  }
}
