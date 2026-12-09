/**
 * Finglish (Persian written in Latin letters) to Persian script, using a word
 * frequency list. Ported from the handwriting prototype (finglish.py).
 *
 * toFarsi(letters, useOdds) takes the written letters, each with the band's 26
 * letter odds when known, and returns the likeliest Persian spelling. With
 * useOdds the band's second-guess letters are tried too, so a misread letter
 * can still land on a real word.
 */

export const ZWNJ = "‌";

export type WrittenLetter = { ch: string; odds: readonly number[] | null };

/** A Persian dictionary: word -> frequency, plus every prefix of every word. */
export class PersianDictionary {
  readonly total: number;
  readonly prefixes = new Set<string>();

  constructor(readonly frequency: ReadonlyMap<string, number>) {
    let total = 0;
    for (const [word, count] of frequency) {
      total += count;
      for (let i = 1; i <= word.length; i++) this.prefixes.add(word.slice(0, i));
    }
    this.total = total || 1;
  }

  /** "word count" lines, Persian letters (and ZWNJ) only. */
  static parse(text: string): PersianDictionary {
    const frequency = new Map<string, number>();
    for (const line of text.split("\n")) {
      const parts = line.trim().split(/\s+/);
      if (parts.length !== 2 || !/^\d+$/.test(parts[1]!)) continue;
      const word = parts[0]!.replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/ة/g, "ه");
      if (!/^[؀-ۿ‌]+$/.test(word)) continue;
      frequency.set(word, (frequency.get(word) ?? 0) + Number(parts[1]));
    }
    return new PersianDictionary(frequency);
  }
}

type Choice = readonly [string, number];
type Position = "s" | "m" | "e";

/** Letter groups -> Persian, with a cost: 0 is the usual spelling, higher is rarer. */
const CONSONANTS: Record<string, readonly Choice[]> = {
  kh: [["خ", 0]], gh: [["ق", 0], ["غ", 0.3]], sh: [["ش", 0]], ch: [["چ", 0]],
  zh: [["ژ", 0]], ph: [["ف", 0.5]], th: [["ت", 0.6], ["ث", 1.2]],
  b: [["ب", 0]], p: [["پ", 0]], t: [["ت", 0], ["ط", 0.8]], j: [["ج", 0]],
  d: [["د", 0]], r: [["ر", 0]], z: [["ز", 0], ["ذ", 1], ["ض", 1], ["ظ", 1.2]],
  s: [["س", 0], ["ص", 0.8], ["ث", 1.4]], f: [["ف", 0]], q: [["ق", 0], ["غ", 0.5]],
  k: [["ک", 0]], g: [["گ", 0]], l: [["ل", 0]], m: [["م", 0]], n: [["ن", 0]],
  v: [["و", 0]], w: [["و", 0]], h: [["ه", 0], ["ح", 0.6]], y: [["ی", 0]],
  c: [["ک", 0.4], ["س", 0.6]], x: [["کس", 0.5]],
};

/** Vowels by position in the word: start, middle, end. */
const VOWELS: Record<string, Record<Position, readonly Choice[]>> = {
  aa: { s: [["آ", 0], ["عا", 0.3]], m: [["ا", 0], ["اع", 0]], e: [["ا", 0]] },
  a: { s: [["ا", 0], ["آ", 0.4], ["ع", 0.4], ["عا", 0.5]], m: [["", 0], ["ا", 0.2], ["ع", 0.6]], e: [["ا", 0], ["ه", 0.4], ["ع", 1]] },
  e: { s: [["ا", 0], ["ع", 0.4]], m: [["", 0], ["ع", 1], ["ی", 1]], e: [["ه", 0], ["", 0.4], ["ی", 0.8]] },
  o: { s: [["ا", 0], ["او", 0.4], ["ع", 0.4]], m: [["", 0], ["و", 0.2], ["ع", 1]], e: [["و", 0], ["ه", 0.6]] },
  i: { s: [["ای", 0], ["ا", 0.5]], m: [["ی", 0], ["", 0.8]], e: [["ی", 0]] },
  ee: { s: [["ای", 0]], m: [["ی", 0]], e: [["ی", 0]] },
  u: { s: [["او", 0]], m: [["و", 0]], e: [["و", 0]] },
  oo: { s: [["او", 0]], m: [["و", 0]], e: [["و", 0]] },
  ou: { s: [["او", 0]], m: [["و", 0]], e: [["و", 0]] },
  ei: { s: [["ای", 0]], m: [["ی", 0]], e: [["ی", 0]] },
  ey: { s: [["ای", 0]], m: [["ی", 0]], e: [["ی", 0]] },
  // lotfan -> لطفا
  an: { s: [], m: [], e: [["ا", 0.6]] },
  ai: { s: [["آی", 0]], m: [["ای", 0], ["ی", 0.3]], e: [["ای", 0]] },
};

const UNITS = Array.from(new Set([...Object.keys(CONSONANTS), ...Object.keys(VOWELS)])).sort((a, b) => b.length - a.length);
/** How much a rarer spelling counts against word frequency. */
const COST_WEIGHT = 2.5;
/** Band odds a second-guess letter needs to be tried, and how many are tried. */
const ALT_MIN = 0.12;
const MAX_ALTS = 2;
/** Spellings costing more than this are not searched. */
const MAX_COST = 6;
/** A split word (mi-, -ha) must beat the whole word by this much. */
const SPLIT_PENALTY = 1;
/** Extra cost of trying a second-guess letter. */
const ALT_PENALTY = 0.5;
const LETTER_A = 97;
const LETTERS = 26;

type Option = readonly [string, number];

/** Per position: the letters to try, with a penalty from the band's odds. */
function letterOptions(letters: readonly WrittenLetter[], useOdds: boolean): Option[][] {
  return letters.map(({ ch, odds }) => {
    const letter = ch.toLowerCase();
    const options: Option[] = [[letter, 0]];
    if (useOdds && odds && odds.length === LETTERS) {
      const code = letter.charCodeAt(0) - LETTER_A;
      const top = Math.max(code >= 0 && code < LETTERS ? odds[code]! : 0, 1e-6);
      const alternatives = odds
        .map((p, i) => [p, String.fromCharCode(LETTER_A + i)] as const)
        .filter(([p, c]) => c !== letter && p >= ALT_MIN)
        .sort((a, b) => b[0] - a[0])
        .slice(0, MAX_ALTS);
      for (const [p, c] of alternatives) options.push([c, -Math.log(Math.min(p / top, 1)) + ALT_PENALTY]);
    }
    return options;
  });
}

/** Every dictionary word (or, without the dictionary, every spelling) the options reach: word -> cost. */
function search(dictionary: PersianDictionary | null, options: readonly Option[][]): Map<string, number> {
  const n = options.length;
  const found = new Map<string, number>();
  const visit = (i: number, built: string, cost: number): void => {
    if (cost > MAX_COST) return;
    if (i === n) {
      if (built && (!dictionary || dictionary.frequency.has(built)) && (!found.has(built) || cost < found.get(built)!)) {
        found.set(built, cost);
      }
      return;
    }
    for (const [ch, penalty] of options[i]!) {
      for (const unit of UNITS) {
        if (!unit.startsWith(ch) || i + unit.length > n) continue;
        let extra = 0;
        let fits = true;
        for (let k = 1; k < unit.length; k++) {
          const match = options[i + k]!.find(([c]) => c === unit[k]);
          if (!match) {
            fits = false;
            break;
          }
          extra += match[1];
        }
        if (!fits) continue;
        const position: Position = i === 0 ? "s" : i + unit.length === n ? "e" : "m";
        const choices = VOWELS[unit] ? VOWELS[unit]![position] : CONSONANTS[unit]!;
        for (const [persian, choiceCost] of choices) {
          const next = built + persian;
          if (dictionary && next && !dictionary.prefixes.has(next)) continue;
          visit(i + unit.length, next, cost + penalty + extra + choiceCost);
        }
      }
    }
  };
  visit(0, "", 0);
  return found;
}

function best(dictionary: PersianDictionary, found: ReadonlyMap<string, number>): { word: string | null; score: number } {
  let word: string | null = null;
  let score = -Infinity;
  for (const [candidate, cost] of found) {
    const value = Math.log((dictionary.frequency.get(candidate) ?? 1) / dictionary.total) - COST_WEIGHT * cost;
    if (value > score) {
      word = candidate;
      score = value;
    }
  }
  return { word, score };
}

/** Rule-only spelling, when no dictionary word fits. */
function plainSpelling(letters: readonly WrittenLetter[]): string {
  const found = search(null, letters.map(({ ch }) => [[ch.toLowerCase(), 0] as Option]));
  let word = "";
  let cost = Infinity;
  for (const [candidate, value] of found) {
    if (value < cost) {
      word = candidate;
      cost = value;
    }
  }
  return word;
}

/** The likeliest Persian spelling of a Finglish word. */
export function toFarsi(dictionary: PersianDictionary, written: readonly WrittenLetter[], useOdds = true): string {
  const letters = written.filter(({ ch }) => /^[a-z]$/i.test(ch));
  if (!letters.length) return "";
  const options = letterOptions(letters, useOdds);
  let { word: result, score } = best(dictionary, search(dictionary, options));
  const latin = letters.map(({ ch }) => ch.toLowerCase()).join("");
  // Verb prefixes (mi-, nemi-) and the plural -ha are written apart with a ZWNJ.
  for (const [prefix, persian] of [["nemi", "نمی"], ["mi", "می"]] as const) {
    if (latin.startsWith(prefix) && latin.length > prefix.length + 1) {
      const rest = best(dictionary, search(dictionary, options.slice(prefix.length)));
      if (rest.word && rest.score - SPLIT_PENALTY > score) {
        result = persian + ZWNJ + rest.word;
        score = rest.score - SPLIT_PENALTY;
      }
    }
  }
  for (const [suffix, persian] of [["haye", "های"], ["ha", "ها"]] as const) {
    if (latin.endsWith(suffix) && latin.length > suffix.length + 1) {
      const stem = best(dictionary, search(dictionary, options.slice(0, -suffix.length)));
      if (stem.word && stem.score - SPLIT_PENALTY > score) {
        result = stem.word + ZWNJ + persian;
        score = stem.score - SPLIT_PENALTY;
      }
    }
  }
  return result ?? plainSpelling(letters);
}
