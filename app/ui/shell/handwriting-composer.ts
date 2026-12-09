/**
 * The text a band handwriting session builds, word by word, with the
 * prototype's two helpers: autocorrect (the dictionary word the band most
 * likely saw) and Finglish (Persian typed in Latin letters, turned into
 * Persian script). Both act when a word ends: a space, a new line, or
 * punctuation. Pure: the word lists come in through WordLists.
 */
import { PersianDictionary, toFarsi, type WrittenLetter } from "./finglish";

/** The band's handwriting symbol indexes for editing (band-core handwriting.rs). */
export const HandwritingSymbol = {
  BACKSPACE: 94,
  ENTER: 95,
  SPACE: 96,
  /** "_", which is mostly what the band sends for a drawn space. */
  UNDERSCORE: 88,
  /** The digit 0, which inside a word is an "o". */
  ZERO: 52,
} as const;
/** Symbols that are not text: the writing pause, and the band's own markers. */
const IGNORED = new Set([87, 97, 98, 99]);

/** Persian punctuation for what the band writes in Latin. */
const PERSIAN_PUNCTUATION: Record<string, string> = { "?": "؟", ",": "،", ";": "؛" };

export type WordLists = {
  english: () => EnglishDictionary | null;
  persian: () => PersianDictionary | null;
};

/** Lowercase English words grouped by length, for autocorrect. */
export class EnglishDictionary {
  readonly words = new Set<string>();
  readonly byLength = new Map<number, string[]>();

  constructor(words: Iterable<string>) {
    for (const word of words) {
      if (!/^[a-z]+$/.test(word) || this.words.has(word)) continue;
      this.words.add(word);
      const list = this.byLength.get(word.length) ?? [];
      list.push(word);
      this.byLength.set(word.length, list);
    }
  }

  static parse(text: string): EnglishDictionary {
    return new EnglishDictionary(text.split("\n").map((line) => line.trim()));
  }
}

/** Probability given a letter without band odds: the written letter, or any other. */
const PLAIN_HIT = 0.9;
const PLAIN_MISS = 0.004;
const ODDS_FLOOR = 1e-4;
/** A correction's average per-letter odds must be at least this. */
const MIN_AVERAGE_ODDS = Math.log(0.02);
const LETTER_A = 97;
const LETTERS = 26;
/** Text kept; older text is dropped. */
const MAX_TEXT = 20_000;

/** The dictionary word the band most likely saw, or null (it is a word already, or nothing fits). */
export function autocorrectWord(dictionary: EnglishDictionary, letters: readonly WrittenLetter[]): string | null {
  const raw = letters.map(({ ch }) => ch).join("").toLowerCase();
  if (raw.length < 2 || !/^[a-z]+$/.test(raw) || dictionary.words.has(raw)) return null;
  let bestWord: string | null = null;
  let bestScore = -Infinity;
  for (const word of dictionary.byLength.get(raw.length) ?? []) {
    let score = 0;
    for (let i = 0; i < word.length; i++) {
      const odds = letters[i]!.odds;
      const code = word.charCodeAt(i) - LETTER_A;
      const p = odds && odds.length === LETTERS ? odds[code]! : word[i] === raw[i] ? PLAIN_HIT : PLAIN_MISS;
      score += Math.log(p + ODDS_FLOOR);
      if (score < bestScore) break;
    }
    if (score > bestScore) {
      bestWord = word;
      bestScore = score;
    }
  }
  return bestWord && bestScore / raw.length > MIN_AVERAGE_ODDS ? bestWord : null;
}

type Fix = { start: number; word: string; original: string };

export class HandwritingComposer {
  /** Text whose words have ended. */
  private committed = "";
  /** The word being written. */
  private word: WrittenLetter[] = [];
  private lastFix: Fix | null = null;

  constructor(
    private readonly lists: WordLists,
    public autocorrect = true,
    public farsi = false,
  ) {}

  get text(): string {
    return this.committed + this.word.map(({ ch }) => ch).join("");
  }

  /** The last autocorrect or Finglish change, while it can still be undone. */
  get undoableFix(): { word: string; original: string } | null {
    return this.lastFix && !this.word.length ? this.lastFix : null;
  }

  clear(): void {
    this.committed = "";
    this.word = [];
    this.lastFix = null;
  }

  /** One symbol from the band. */
  addSymbol(index: number, symbol: string, odds: readonly number[] | null): void {
    if (index === HandwritingSymbol.BACKSPACE) return this.backspace();
    if (index === HandwritingSymbol.ENTER) return this.endWord("\n");
    if (index === HandwritingSymbol.SPACE || index === HandwritingSymbol.UNDERSCORE) return this.space();
    if (IGNORED.has(index) || !symbol) return;
    const ch = index === HandwritingSymbol.ZERO && this.word.length ? "o" : symbol;
    if (/^[a-z]$/i.test(ch)) {
      this.word.push({ ch, odds });
      this.lastFix = null;
    } else {
      // Punctuation and digits end the word first.
      this.endWord(this.farsi ? PERSIAN_PUNCTUATION[ch] ?? ch : ch);
    }
    this.trim();
  }

  /** End the word with a space (unless the text already ends in one). */
  space(): void {
    if (!this.word.length && (this.committed === "" || /\s$/.test(this.committed))) return;
    this.endWord(" ");
  }

  newLine(): void {
    this.endWord("\n");
  }

  backspace(): void {
    this.lastFix = null;
    if (this.word.length) {
      this.word.pop();
      return;
    }
    if (!this.committed) return;
    this.committed = Array.from(this.committed).slice(0, -1).join("");
    // Reopen the Latin word before the caret, so new letters join it.
    const open = /[A-Za-z]+$/.exec(this.committed);
    if (open) {
      this.word = Array.from(open[0], (ch) => ({ ch, odds: null }));
      this.committed = this.committed.slice(0, open.index);
    }
  }

  /** Put back what was written before the last autocorrect or Finglish change; false if there is none. */
  undoFix(): boolean {
    const fix = this.lastFix;
    if (!fix || this.word.length) return false;
    // Only right after the change (the changed word plus at most its separator).
    const tail = this.committed.slice(fix.start);
    if (!tail.startsWith(fix.word) || tail.length > fix.word.length + 1) return false;
    this.committed = this.committed.slice(0, fix.start) + fix.original + tail.slice(fix.word.length);
    this.lastFix = null;
    return true;
  }

  private endWord(separator: string): void {
    if (this.word.length) {
      const raw = this.word.map(({ ch }) => ch).join("");
      const start = this.committed.length;
      let out = raw;
      if (this.farsi) {
        const dictionary = this.lists.persian();
        out = (dictionary && toFarsi(dictionary, this.word, this.autocorrect)) || raw;
      } else if (this.autocorrect) {
        const dictionary = this.lists.english();
        const fixed = dictionary ? autocorrectWord(dictionary, this.word) : null;
        if (fixed && fixed !== raw.toLowerCase()) out = /^[A-Z]/.test(raw) ? fixed[0]!.toUpperCase() + fixed.slice(1) : fixed;
      }
      this.lastFix = out !== raw ? { start, word: out, original: raw } : null;
      this.committed += out;
      this.word = [];
    }
    this.committed += separator;
    this.trim();
  }

  private trim(): void {
    if (this.committed.length <= MAX_TEXT) return;
    this.committed = this.committed.slice(-MAX_TEXT);
    this.lastFix = null;
  }
}
