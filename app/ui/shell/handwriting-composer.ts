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

/** Text between words: a space, a line break, punctuation or a digit. */
type Separator = { kind: "sep"; text: string };
/**
 * A written word. It is shown as written (Latin letters) while open for
 * editing; once finished it shows `out`, its autocorrected or Persian form
 * (null: kept as written).
 */
type Word = { kind: "word"; letters: WrittenLetter[]; out: string | null; keepLatin: boolean };
type Token = Separator | Word;

const latinOf = (word: Word): string => word.letters.map(({ ch }) => ch).join("");

/** Where the next letter goes, and the shape of the text around it, for drawing. */
export type ComposerCaret = { index: number; atEnd: boolean };

/**
 * Builds text from the band's handwritten symbols. The text is a run of
 * words and separators with a caret; the word at the caret is open and shows
 * the letters as written. When it is finished (a separator, or the caret
 * leaving it) it becomes its autocorrected or Finglish form; reopening it
 * (backspace into it, or moving the caret into it) shows the letters again.
 */
export class HandwritingComposer {
  private tokens: Token[] = [];
  /** Caret: before tokens[gap] when no word is open. */
  private gap = 0;
  /** The open word's index and the caret's offset in its letters, or null. */
  private open: { index: number; offset: number } | null = null;
  /** The last finished word that was changed, while that can still be undone. */
  private lastFix: Word | null = null;

  constructor(
    private readonly lists: WordLists,
    public autocorrect = true,
    public farsi = false,
  ) {}

  private shown(token: Token, index: number): string {
    if (token.kind === "sep") return token.text;
    return this.open?.index === index || token.out === null ? latinOf(token) : token.out;
  }

  get text(): string {
    return this.tokens.map((token, index) => this.shown(token, index)).join("");
  }

  /** The caret as an index into text (in UTF-16 units), and whether it is at the end. */
  get caret(): ComposerCaret {
    const stop = this.open ? this.open.index : this.gap;
    let index = 0;
    for (let i = 0; i < stop; i++) index += this.shown(this.tokens[i]!, i).length;
    if (this.open) index += latinOf(this.tokens[this.open.index] as Word).slice(0, this.open.offset).length;
    return { index, atEnd: index === this.text.length };
  }

  /** The last autocorrect or Finglish change, while it can still be undone. */
  get undoableFix(): { word: string; original: string } | null {
    const fix = this.lastFix;
    if (!fix || this.open || fix.out === null || !this.tokens.includes(fix)) return null;
    return { word: fix.out, original: latinOf(fix) };
  }

  clear(): void {
    this.tokens = [];
    this.gap = 0;
    this.open = null;
    this.lastFix = null;
  }

  /** One symbol from the band. */
  /** The next written letter comes out a capital (the writer chose Capital letter). */
  capitalNext = false;

  addSymbol(index: number, symbol: string, odds: readonly number[] | null): void {
    if (index === HandwritingSymbol.BACKSPACE) return this.backspace();
    if (index === HandwritingSymbol.ENTER) return this.newLine();
    if (index === HandwritingSymbol.SPACE || index === HandwritingSymbol.UNDERSCORE) return this.space();
    if (IGNORED.has(index) || !symbol) return;
    const inWord = this.open !== null && this.open.offset > 0;
    const ch = index === HandwritingSymbol.ZERO && inWord ? "o" : symbol;
    if (/^[a-z]$/i.test(ch)) {
      this.addLetter({ ch: this.capitalNext ? ch.toUpperCase() : ch, odds });
      this.capitalNext = false;
    }
    else this.addSeparator(this.farsi ? PERSIAN_PUNCTUATION[ch] ?? ch : ch);
    this.trim();
  }

  /** A space (unless there is one already, or nothing before the caret). */
  space(): void {
    const before = this.textBeforeCaret();
    if (before === "" || /\s$/.test(before)) {
      if (this.open) this.closeOpen("after");
      return;
    }
    this.addSeparator(" ");
  }

  newLine(): void {
    this.addSeparator("\n");
  }

  /** Erase the character before the caret. A finished word turns back into its letters first. */
  backspace(): void {
    this.lastFix = null;
    if (this.open && this.open.offset > 0) {
      const word = this.tokens[this.open.index] as Word;
      word.letters.splice(this.open.offset - 1, 1);
      this.open.offset--;
      if (!word.letters.length) {
        this.tokens.splice(this.open.index, 1);
        this.gap = this.open.index;
        this.open = null;
        this.mergeAround(this.gap);
      }
      return;
    }
    if (this.open) this.closeOpen("before");
    const previous = this.tokens[this.gap - 1];
    if (!previous) return;
    if (previous.kind === "sep") {
      const chars = Array.from(previous.text);
      chars.pop();
      if (chars.length) previous.text = chars.join("");
      else {
        this.tokens.splice(this.gap - 1, 1);
        this.gap--;
        this.mergeAround(this.gap);
      }
      return;
    }
    // A finished word: reopen it as written, minus its last letter.
    this.open = { index: this.gap - 1, offset: previous.letters.length };
    previous.keepLatin = false;
    this.backspace();
  }

  /** Move the caret one character left (-1) or right (+1), without changing the text. */
  moveCaret(direction: -1 | 1): void {
    this.lastFix = null;
    if (this.open) {
      const word = this.tokens[this.open.index] as Word;
      const from = this.open.offset;
      const offset = from + direction;
      if (offset > 0 && offset < word.letters.length) {
        this.open.offset = offset;
        return;
      }
      // Leaving the word: it is finished. Landing on its edge stops there;
      // already on the edge, the caret goes on past it.
      this.closeOpen(direction < 0 ? "before" : "after");
      if (offset === 0 || offset === word.letters.length) return;
    }
    const next = direction < 0 ? this.tokens[this.gap - 1] : this.tokens[this.gap];
    if (!next) return;
    if (next.kind === "sep") {
      this.gap += direction;
      return;
    }
    // Into a word: one letter in from its edge (a single letter: past it).
    if (next.letters.length < 2) {
      this.gap += direction;
      return;
    }
    const index = direction < 0 ? this.gap - 1 : this.gap;
    this.open = { index, offset: direction < 0 ? next.letters.length - 1 : 1 };
  }

  /** Put back what was written before the last autocorrect or Finglish change; false if there is none. */
  undoFix(): boolean {
    const fix = this.lastFix;
    if (!this.undoableFix || !fix) return false;
    fix.out = null;
    fix.keepLatin = true;
    this.lastFix = null;
    return true;
  }

  private textBeforeCaret(): string {
    return this.text.slice(0, this.caret.index);
  }

  private addLetter(letter: WrittenLetter): void {
    this.lastFix = null;
    if (!this.open) {
      // Join a word touching the caret, else start one.
      const before = this.tokens[this.gap - 1];
      const after = this.tokens[this.gap];
      if (before?.kind === "word") this.open = { index: this.gap - 1, offset: before.letters.length };
      else if (after?.kind === "word") this.open = { index: this.gap, offset: 0 };
      else {
        this.tokens.splice(this.gap, 0, { kind: "word", letters: [], out: null, keepLatin: false });
        this.open = { index: this.gap, offset: 0 };
      }
    }
    const word = this.tokens[this.open.index] as Word;
    word.keepLatin = false;
    word.letters.splice(this.open.offset, 0, letter);
    this.open.offset++;
  }

  private addSeparator(text: string): void {
    if (this.open) {
      const { index, offset } = this.open;
      const word = this.tokens[index] as Word;
      if (offset > 0 && offset < word.letters.length) {
        // In the middle of a word: split it there.
        const rest: Word = { kind: "word", letters: word.letters.splice(offset), out: null, keepLatin: false };
        this.tokens.splice(index + 1, 0, rest);
        this.finish(rest);
        this.closeOpen("after");
      } else {
        this.closeOpen(offset === 0 ? "before" : "after");
      }
    }
    this.tokens.splice(this.gap, 0, { kind: "sep", text });
    this.gap++;
  }

  /** Finish the open word and put the caret before or after it. */
  private closeOpen(side: "before" | "after"): void {
    if (!this.open) return;
    const { index } = this.open;
    this.open = null;
    const word = this.tokens[index] as Word;
    const changed = this.finish(word);
    this.gap = side === "before" ? index : index + 1;
    this.lastFix = changed && side === "after" ? word : null;
  }

  /** Work out a finished word's shown form. Returns whether it differs from the letters. */
  private finish(word: Word): boolean {
    const raw = latinOf(word);
    word.out = null;
    if (word.keepLatin) return false;
    let out = raw;
    if (this.farsi) {
      const dictionary = this.lists.persian();
      out = (dictionary && toFarsi(dictionary, word.letters, this.autocorrect)) || raw;
    } else if (this.autocorrect) {
      const dictionary = this.lists.english();
      const fixed = dictionary ? autocorrectWord(dictionary, word.letters) : null;
      if (fixed && fixed !== raw.toLowerCase()) out = /^[A-Z]/.test(raw) ? fixed[0]!.toUpperCase() + fixed.slice(1) : fixed;
    }
    if (out === raw) return false;
    word.out = out;
    return true;
  }

  /** After a removal at `gap`: words now touching become one, and separators join. */
  private mergeAround(gap: number): void {
    const before = this.tokens[gap - 1];
    const after = this.tokens[gap];
    if (!before || !after || before.kind !== after.kind) return;
    if (before.kind === "sep" && after.kind === "sep") {
      before.text += after.text;
      this.tokens.splice(gap, 1);
      return;
    }
    const left = before as Word;
    const right = after as Word;
    const offset = left.letters.length;
    left.letters.push(...right.letters);
    this.tokens.splice(gap, 1);
    this.open = { index: gap - 1, offset };
  }

  private trim(): void {
    while (this.text.length > MAX_TEXT && this.tokens.length > 1 && (this.open?.index ?? this.gap) > 0) {
      this.tokens.shift();
      if (this.open) this.open.index--;
      else this.gap--;
      this.lastFix = null;
    }
  }
}
