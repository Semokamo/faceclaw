/**
 * Conversate's record of a conversation: what was said (final pieces with the time they
 * were heard, and the piece still being spoken) and the help shown along the way.
 */

export type HeardLine = { atMs: number; text: string };
export type HelpEntry = { atMs: number; lines: string[] };

/** New help is asked for once this much new speech has come... */
export const HELP_AFTER_CHARS = 80;
/** ...and at least this long after the last ask. */
export const HELP_MIN_INTERVAL_MS = 12_000;

export class Conversation {
  readonly heard: HeardLine[] = [];
  readonly help: HelpEntry[] = [];
  partial = "";
  /** Characters of final speech when help was last asked for. */
  private askedAtChars = 0;
  private askedAtMs = -Infinity;
  private chars = 0;

  constructor(readonly startedAtMs: number) {}

  /** A transcript event: a final piece is kept, a partial replaces the last partial. */
  accept(text: string, isFinal: boolean, nowMs: number): void {
    const trimmed = text.trim();
    if (!isFinal) {
      this.partial = trimmed;
      return;
    }
    this.partial = "";
    if (!trimmed) return;
    this.heard.push({ atMs: nowMs - this.startedAtMs, text: trimmed });
    this.chars += trimmed.length + 1;
  }

  /** Everything heard, one line per piece, the partial last. */
  transcript(): string {
    const lines = this.heard.map((line) => line.text);
    if (this.partial) lines.push(this.partial);
    return lines.join("\n");
  }

  /** Whether enough new speech has come to ask for help again. */
  wantsHelp(nowMs: number): boolean {
    return this.chars - this.askedAtChars >= HELP_AFTER_CHARS && nowMs - this.askedAtMs >= HELP_MIN_INTERVAL_MS;
  }

  /** Mark an ask (automatic or the wearer's tap). */
  asked(nowMs: number): void {
    this.askedAtChars = this.chars;
    this.askedAtMs = nowMs;
  }

  addHelp(lines: string[], nowMs: number): void {
    if (lines.length) this.help.push({ atMs: nowMs - this.startedAtMs, lines });
  }

  /** The saved transcript: times, what was heard, and the help shown. */
  savedText(title: string): string {
    const out = [title, ""];
    for (const line of this.heard) out.push(`[${clock(line.atMs)}] ${line.text}`);
    if (this.help.length) {
      out.push("", "Help shown");
      for (const entry of this.help) for (const line of entry.lines) out.push(`[${clock(entry.atMs)}] ${line}`);
    }
    return `${out.join("\n")}\n`;
  }
}

/** 0:00 / 1:05:09 from milliseconds. */
export function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}
