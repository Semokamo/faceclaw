/**
 * Right-to-left text (Persian, Arabic, Hebrew) for the glasses' glyph-by-glyph
 * renderers, which draw one codepoint after another, left to right, with no
 * shaping. A line of logical text is turned into its visual form here:
 *
 *  1. Arabic-script letters take their joined shapes (isolated, initial, medial,
 *     final) as Unicode presentation forms, including the lam-alef ligatures and
 *     the Persian letters پ چ ژ ک گ ی. The fallback face (Vazirmatn, ui-fonts.ts)
 *     covers those forms.
 *  2. The line is reordered for display: a simplified Unicode bidi algorithm with
 *     the paragraph direction taken from the first strong character, numbers and
 *     Latin runs kept left to right inside right-to-left text, and brackets
 *     mirrored in right-to-left runs.
 *
 * Fonts (BdfFont, TtfFont) call visualLine() per line from drawText/measureText
 * when a line contains right-to-left characters, and draw it with the face that
 * rtlFace() returns. Pure: no NativeScript imports, so the node tests load it.
 *
 * Regexes here avoid \p{...}: the iOS runtime's V8 can't parse them
 * (tests/ios-bundle-guards.test.cjs).
 */

/** Hebrew, Arabic, Syriac, Thaana, NKo and Arabic presentation forms. */
const RTL_CHARS = /[֐-ࣿיִ-﷿ﹰ-﻿]/;

export function containsRtl(text: string): boolean {
  return RTL_CHARS.test(text);
}

// ---- Shaping -----------------------------------------------------------------

/** Presentation forms: [isolated, final, initial, medial]; right-joining letters have two. */
type Forms = readonly [number, number, number?, number?];

const FORMS: ReadonlyMap<number, Forms> = new Map<number, Forms>([
  [0x0621, [0xfe80, 0xfe80]],
  [0x0622, [0xfe81, 0xfe82]],
  [0x0623, [0xfe83, 0xfe84]],
  [0x0624, [0xfe85, 0xfe86]],
  [0x0625, [0xfe87, 0xfe88]],
  [0x0626, [0xfe89, 0xfe8a, 0xfe8b, 0xfe8c]],
  [0x0627, [0xfe8d, 0xfe8e]],
  [0x0628, [0xfe8f, 0xfe90, 0xfe91, 0xfe92]],
  [0x0629, [0xfe93, 0xfe94]],
  [0x062a, [0xfe95, 0xfe96, 0xfe97, 0xfe98]],
  [0x062b, [0xfe99, 0xfe9a, 0xfe9b, 0xfe9c]],
  [0x062c, [0xfe9d, 0xfe9e, 0xfe9f, 0xfea0]],
  [0x062d, [0xfea1, 0xfea2, 0xfea3, 0xfea4]],
  [0x062e, [0xfea5, 0xfea6, 0xfea7, 0xfea8]],
  [0x062f, [0xfea9, 0xfeaa]],
  [0x0630, [0xfeab, 0xfeac]],
  [0x0631, [0xfead, 0xfeae]],
  [0x0632, [0xfeaf, 0xfeb0]],
  [0x0633, [0xfeb1, 0xfeb2, 0xfeb3, 0xfeb4]],
  [0x0634, [0xfeb5, 0xfeb6, 0xfeb7, 0xfeb8]],
  [0x0635, [0xfeb9, 0xfeba, 0xfebb, 0xfebc]],
  [0x0636, [0xfebd, 0xfebe, 0xfebf, 0xfec0]],
  [0x0637, [0xfec1, 0xfec2, 0xfec3, 0xfec4]],
  [0x0638, [0xfec5, 0xfec6, 0xfec7, 0xfec8]],
  [0x0639, [0xfec9, 0xfeca, 0xfecb, 0xfecc]],
  [0x063a, [0xfecd, 0xfece, 0xfecf, 0xfed0]],
  [0x0641, [0xfed1, 0xfed2, 0xfed3, 0xfed4]],
  [0x0642, [0xfed5, 0xfed6, 0xfed7, 0xfed8]],
  [0x0643, [0xfed9, 0xfeda, 0xfedb, 0xfedc]],
  [0x0644, [0xfedd, 0xfede, 0xfedf, 0xfee0]],
  [0x0645, [0xfee1, 0xfee2, 0xfee3, 0xfee4]],
  [0x0646, [0xfee5, 0xfee6, 0xfee7, 0xfee8]],
  [0x0647, [0xfee9, 0xfeea, 0xfeeb, 0xfeec]],
  [0x0648, [0xfeed, 0xfeee]],
  [0x0649, [0xfeef, 0xfef0]],
  [0x064a, [0xfef1, 0xfef2, 0xfef3, 0xfef4]],
  // Persian
  [0x067e, [0xfb56, 0xfb57, 0xfb58, 0xfb59]],
  [0x0686, [0xfb7a, 0xfb7b, 0xfb7c, 0xfb7d]],
  [0x0698, [0xfb8a, 0xfb8b]],
  [0x06a9, [0xfb8e, 0xfb8f, 0xfb90, 0xfb91]],
  [0x06af, [0xfb92, 0xfb93, 0xfb94, 0xfb95]],
  [0x06cc, [0xfbfc, 0xfbfd, 0xfbfe, 0xfbff]],
]);

const HAMZA = 0x0621;
const LAM = 0x0644;
const TATWEEL = 0x0640;
const ZWNJ = 0x200c;
const ZWJ = 0x200d;

/** Lam followed by an alef: [isolated, final] ligature. */
const LAM_ALEF: ReadonlyMap<number, readonly [number, number]> = new Map([
  [0x0622, [0xfef5, 0xfef6]],
  [0x0623, [0xfef7, 0xfef8]],
  [0x0625, [0xfef9, 0xfefa]],
  [0x0627, [0xfefb, 0xfefc]],
]);

const FORM_ISOLATED = 0;
const FORM_FINAL = 1;
const FORM_INITIAL = 2;
const FORM_MEDIAL = 3;

/** Harakat and other marks that don't break joining. */
function isTransparent(cp: number): boolean {
  return (cp >= 0x064b && cp <= 0x065f) || cp === 0x0670 || (cp >= 0x06d6 && cp <= 0x06ed);
}

/** Joins on both sides (has initial and medial forms), or is the tatweel. */
function joinsForward(cp: number): boolean {
  if (cp === TATWEEL || cp === ZWJ) return true;
  const forms = FORMS.get(cp);
  return forms !== undefined && forms[FORM_INITIAL] !== undefined;
}

/** Joins to the letter before it (any letter with a final form, or the tatweel). */
function joinsBackward(cp: number): boolean {
  if (cp === TATWEEL || cp === ZWJ) return true;
  return FORMS.has(cp) && cp !== HAMZA;
}

/** Index of the nearest non-transparent codepoint from `i` stepping by `step`, or -1. */
function neighbor(cps: readonly number[], i: number, step: number): number {
  for (let j = i + step; j >= 0 && j < cps.length; j += step) {
    if (!isTransparent(cps[j]!)) return j;
  }
  return -1;
}

/** Logical text with Arabic-script letters replaced by their joined presentation forms. */
export function shapeArabic(text: string): string {
  const cps = Array.from(text, (ch) => ch.codePointAt(0)!);
  const out: number[] = [];
  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i]!;
    if (cp === ZWNJ || cp === ZWJ) continue; // their work is done once letters are shaped
    const prev = neighbor(cps, i, -1);
    const joinsPrev = prev >= 0 && joinsForward(cps[prev]!) && joinsBackward(cp);
    if (cp === LAM) {
      const next = neighbor(cps, i, 1);
      const ligature = next >= 0 ? LAM_ALEF.get(cps[next]!) : undefined;
      if (ligature) {
        out.push(joinsPrev ? ligature[1] : ligature[0]);
        // Marks between lam and alef stay; the alef itself is consumed.
        for (let j = i + 1; j < next; j++) out.push(cps[j]!);
        i = next;
        continue;
      }
    }
    const forms = FORMS.get(cp);
    if (!forms) {
      out.push(cp);
      continue;
    }
    const next = neighbor(cps, i, 1);
    const joinsNext = joinsForward(cp) && next >= 0 && joinsBackward(cps[next]!);
    let form = FORM_ISOLATED;
    if (joinsPrev && joinsNext) form = FORM_MEDIAL;
    else if (joinsPrev) form = FORM_FINAL;
    else if (joinsNext) form = FORM_INITIAL;
    out.push(forms[form] ?? forms[FORM_ISOLATED]);
  }
  return String.fromCodePoint(...out);
}

// ---- Bidi ----------------------------------------------------------------------

type BidiClass = "L" | "R" | "EN" | "N";

function isDigit(cp: number): boolean {
  return (cp >= 0x30 && cp <= 0x39) || (cp >= 0x0660 && cp <= 0x0669) || (cp >= 0x06f0 && cp <= 0x06f9);
}

function bidiClass(cp: number): BidiClass {
  if (isDigit(cp)) return "EN";
  if (RTL_CHARS.test(String.fromCodePoint(cp))) {
    // Arabic punctuation (، ؛ ؟) is neutral; letters and marks are right-to-left.
    return cp === 0x060c || cp === 0x061b || cp === 0x061f ? "N" : "R";
  }
  if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) return "L";
  // Other letters (Latin-1 and beyond, CJK, ...) read left to right; ASCII
  // and general punctuation, symbols and spaces are neutral.
  if (cp >= 0xc0 && !(cp >= 0x2000 && cp <= 0x2bff) && !(cp >= 0x3000 && cp <= 0x303f)) return "L";
  return "N";
}

const MIRRORED: ReadonlyMap<number, number> = new Map([
  [0x28, 0x29], [0x29, 0x28], [0x5b, 0x5d], [0x5d, 0x5b], [0x7b, 0x7d], [0x7d, 0x7b],
  [0x3c, 0x3e], [0x3e, 0x3c], [0xab, 0xbb], [0xbb, 0xab],
]);

/** Paragraph direction from the first strong character: true for right to left. */
export function isRtlParagraph(text: string): boolean {
  for (const ch of text) {
    const cls = bidiClass(ch.codePointAt(0)!);
    if (cls === "R") return true;
    if (cls === "L") return false;
  }
  return false;
}

/** Reverse every maximal run of entries whose level is at least `level`, in place. */
function reverseRuns(items: number[], levels: number[], level: number): void {
  let i = 0;
  while (i < items.length) {
    if (levels[i]! < level) {
      i++;
      continue;
    }
    let j = i;
    while (j < items.length && levels[j]! >= level) j++;
    items.splice(i, j - i, ...items.slice(i, j).reverse());
    levels.splice(i, j - i, ...levels.slice(i, j).reverse());
    i = j;
  }
}

/** One line (no newlines) of logical text, reordered left to right for display. */
function reorderLine(text: string): string {
  const cps = Array.from(text, (ch) => ch.codePointAt(0)!);
  const classes = cps.map(bidiClass);
  const rtl = isRtlParagraph(text);
  const base = rtl ? 1 : 0;
  // Strong direction of each position: R or L; numbers count as right-to-left
  // for the neutrals around them inside right-to-left text, as in the UBA.
  const strong = (cls: BidiClass): "R" | "L" | null =>
    cls === "R" ? "R" : cls === "L" ? "L" : cls === "EN" ? (rtl ? "R" : null) : null;
  const levels: number[] = cps.map(() => base);
  let lastStrong: "R" | "L" = rtl ? "R" : "L";
  for (let i = 0; i < cps.length; i++) {
    const cls = classes[i]!;
    if (cls === "R") {
      levels[i] = 1;
    } else if (cls === "L") {
      levels[i] = rtl ? 2 : 0;
    } else if (cls === "EN") {
      // Numbers read left to right: one level above any right-to-left text.
      levels[i] = rtl || lastStrong === "R" ? 2 : 0;
    } else {
      // A neutral between two strongs of one direction takes it; otherwise the paragraph's.
      let after: "R" | "L" | null = null;
      for (let j = i + 1; j < cps.length && after === null; j++) after = strong(classes[j]!);
      const before = lastStrong;
      const dir = after === null ? (rtl ? "R" : "L") : before === after ? before : rtl ? "R" : "L";
      levels[i] = dir === "R" ? 1 : rtl ? 2 : 0;
      // Inside a number (1,000 or 3.5) separators stay with the digits.
      const prevDigit = i > 0 && classes[i - 1] === "EN";
      const nextDigit = i + 1 < cps.length && classes[i + 1] === "EN";
      if (prevDigit && nextDigit && (cps[i] === 0x2c || cps[i] === 0x2e || cps[i] === 0x3a || cps[i] === 0x2f)) {
        levels[i] = levels[i - 1]!;
      }
    }
    const s = strong(cls);
    if (s && cls !== "EN") lastStrong = s;
  }
  // Mirror brackets on right-to-left levels.
  const out = cps.map((cp, i) => (levels[i]! % 2 === 1 ? MIRRORED.get(cp) ?? cp : cp));
  const maxLevel = Math.max(0, ...levels);
  for (let level = maxLevel; level >= 1; level--) reverseRuns(out, levels, level);
  return String.fromCodePoint(...out);
}

/**
 * The visual form of logical text: shaped, then each line reordered for
 * left-to-right drawing. Text without right-to-left characters is returned as is.
 */
export function visualLine(text: string): string {
  if (!containsRtl(text)) return text;
  return text.split("\n").map((line) => reorderLine(shapeArabic(line))).join("\n");
}

// ---- The face that draws it --------------------------------------------------

/** What a right-to-left fallback face needs: a font that can draw the visual text. */
export type RtlFace = {
  readonly ascent: number;
  readonly lineHeight: number;
  measureVisual(text: string): number;
  drawVisual(image: unknown, x: number, y: number, text: string, value: number): void;
};

/**
 * What a font needs to draw right-to-left text: the face for its line height and
 * the visual form of a line. Published on globalThis (per JS context) rather than
 * imported, so bdffont.ts and ttf-font.ts stay loadable on their own in the node
 * tests; their copy of the character test is RTL_CHARS above (keep them in sync).
 */
export type RtlRenderer = {
  face(lineHeight: number): RtlFace | null;
  visual(text: string): string;
};

export const RTL_RENDERER_KEY = "__faceclawRtlRenderer";

/** Registered by ui-fonts.ts: the face (Vazirmatn) to draw right-to-left text at a line height. */
export function setRtlFaceProvider(provider: ((lineHeight: number) => RtlFace | null) | null): void {
  const renderer: RtlRenderer | undefined = provider
    ? {
        face: (lineHeight) => {
          try {
            return provider(lineHeight);
          } catch {
            return null;
          }
        },
        visual: visualLine,
      }
    : undefined;
  (globalThis as Record<string, unknown>)[RTL_RENDERER_KEY] = renderer;
}
