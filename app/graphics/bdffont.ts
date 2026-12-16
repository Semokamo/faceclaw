import { knownFolders } from "@nativescript/core";
import type { GrayImage } from "./image";

export type Glyph = {
  encoding: number;
  dwidthX: number;
  bbxWidth: number;
  bbxHeight: number;
  bbxX: number;
  bbxY: number;
  bitmapRows: number[];
  /**
   * Antialiased coverage, bbxWidth*bbxHeight 4bpp levels (0..15) row-major.
   * When present the glyph is an AA raster (e.g. a TTF render; see
   * ttf-font.ts) and bitmapRows is unused/empty; when absent the glyph is
   * 1bpp via bitmapRows.
   */
  coverage?: Uint8Array;
  /** Exact (fractional) advance in pixels; dwidthX is its integer stand-in. */
  advance?: number;
};

/** What BdfFont.setGlyphSource borrows missing characters from (a TtfFont). */
export type GlyphSource = { getGlyph(codePoint: number): Glyph | undefined };

/** C0 controls, DEL and C1 controls: never drawn, so never borrowed. */
const LAST_C0_CONTROL = 0x1f;
const FIRST_DEL_OR_C1 = 0x7f;
const LAST_C1_CONTROL = 0x9f;
function isPrintable(codePoint: number): boolean {
  return codePoint > LAST_C0_CONTROL && (codePoint < FIRST_DEL_OR_C1 || codePoint > LAST_C1_CONTROL);
}

const SPACE_CODE_POINT = 32;
/** No-break space: below it (ASCII and controls) nothing is a special space or invisible mark. */
const FIRST_SPECIAL_SPACE = 0xa0;
/** Unicode space characters (Zs) past ASCII: no-break, en/em, thin, hair, narrow no-break, ideographic. */
const SPACE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x00a0, 0x00a0], [0x1680, 0x1680], [0x2000, 0x200a], [0x202f, 0x202f], [0x205f, 0x205f], [0x3000, 0x3000],
];
/**
 * Characters that take no room: soft hyphen, format controls (zero-width space and joiner,
 * direction marks and embeddings, word joiner, byte-order mark), variation selectors and the
 * tag characters in flag emoji. Explicit ranges: the iOS runtime cannot parse Unicode property regexes.
 */
const INVISIBLE_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x00ad, 0x00ad], [0x061c, 0x061c], [0x180e, 0x180e], [0x200b, 0x200f], [0x202a, 0x202e],
  [0x2060, 0x2064], [0x2066, 0x206f], [0xfe00, 0xfe0f], [0xfeff, 0xfeff], [0xe0000, 0xe007f],
];

function inRanges(codePoint: number, ranges: ReadonlyArray<readonly [number, number]>): boolean {
  return ranges.some(([first, last]) => codePoint >= first && codePoint <= last);
}

const EMPTY_GLYPH: Glyph = { encoding: 0, dwidthX: 0, bbxWidth: 0, bbxHeight: 0, bbxX: 0, bbxY: 0, bitmapRows: [] };

/**
 * Invisible marks (a zero-width joiner inside an emoji, direction marks) draw as nothing,
 * even in faces like Unifont that give them a visible dashed box.
 */
function invisibleGlyph(codePoint: number): Glyph | undefined {
  return codePoint >= FIRST_SPECIAL_SPACE && inRanges(codePoint, INVISIBLE_RANGES) ? { ...EMPTY_GLYPH, encoding: codePoint } : undefined;
}

let nextFontFingerprintId = 1;

/**
 * Allocate a process-local font fingerprint id. Shared by every font class
 * that participates in PlacedGlyph fingerprints (BdfFont, TtfFont) so ids
 * never collide across font kinds.
 */
export function allocateFontFingerprintId(): number {
  return nextFontFingerprintId++;
}

export class BdfFont {
  /**
   * Process-local identity for content fingerprints (fonts are cached
   * singletons, so two draws with the same id + encoding are the same glyph
   * bitmap). Only meaningful within one JS context; never persist it.
   */
  readonly fingerprintId = allocateFontFingerprintId();
  /**
   * Stable cross-context identity for the on-glasses glyph atlas (the
   * embedded font name). Worker threads and the main thread must agree on
   * it, unlike fingerprintId. Fonts without one (ad-hoc parses) simply never
   * participate in texture caching — their glyphs stay baked.
   */
  readonly atlasKey: string | null;
  readonly ascent: number;
  readonly descent: number;
  readonly lineHeight: number;
  readonly defaultChar: number;
  /**
   * Font consulted for code points this font has no glyph for. Used so a
   * partial-coverage face (e.g. TerminusV, which only ships ISO-8859-1) can
   * borrow glyphs from a full-coverage face of the same pixel height. The
   * fallback's glyphs are drawn with *this* font's ascent, so the two must
   * share a baseline (ascent/descent) for the result to line up.
   */
  private readonly fallback?: BdfFont;
  private readonly glyphs: Map<number, Glyph>;

  constructor(opts: {
    ascent: number;
    descent: number;
    defaultChar: number;
    glyphs: Map<number, Glyph>;
    fallback?: BdfFont;
    atlasKey?: string;
  }) {
    this.ascent = opts.ascent;
    this.descent = opts.descent;
    this.lineHeight = opts.ascent + opts.descent;
    this.defaultChar = opts.defaultChar;
    this.glyphs = opts.glyphs;
    this.fallback = opts.fallback;
    this.atlasKey = opts.atlasKey ?? null;
  }

  static parse(source: string, opts: { fallback?: BdfFont; minEncoding?: number; atlasKey?: string } = {}): BdfFont {
    const minEncoding = opts.minEncoding ?? 0;
    const lines = source.replace(/\r/g, "").split("\n");
    let ascent = 10;
    let descent = 2;
    let defaultChar = 63;
    const glyphs = new Map<number, Glyph>();

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (line.startsWith("FONT_ASCENT ")) {
        ascent = parseInt(line.slice("FONT_ASCENT ".length), 10);
        continue;
      }
      if (line.startsWith("FONT_DESCENT ")) {
        descent = parseInt(line.slice("FONT_DESCENT ".length), 10);
        continue;
      }
      if (line.startsWith("DEFAULT_CHAR ")) {
        defaultChar = parseInt(line.slice("DEFAULT_CHAR ".length), 10);
        continue;
      }
      if (!line.startsWith("STARTCHAR ")) {
        continue;
      }

      let encoding = -1;
      let dwidthX = 0;
      let bbxWidth = 0;
      let bbxHeight = 0;
      let bbxX = 0;
      let bbxY = 0;
      const bitmapRows: number[] = [];

      for (i = i + 1; i < lines.length; i++) {
        const inner = lines[i]!.trimEnd(); // Some BDFs (Unifont) end keyword lines with a space.
        if (inner.startsWith("ENCODING ")) {
          encoding = parseInt(inner.slice("ENCODING ".length), 10);
          continue;
        }
        if (inner.startsWith("DWIDTH ")) {
          dwidthX = parseInt(inner.slice("DWIDTH ".length).split(/\s+/)[0]!, 10);
          continue;
        }
        if (inner.startsWith("BBX ")) {
          const [w, h, x, y] = inner
            .slice("BBX ".length)
            .split(/\s+/)
            .map((value) => parseInt(value, 10));
          bbxWidth = w!;
          bbxHeight = h!;
          bbxX = x!;
          bbxY = y!;
          continue;
        }
        if (inner === "BITMAP") {
          for (let row = 0; row < bbxHeight && i + 1 < lines.length; row++) {
            const bitmapLine = lines[++i]!;
            bitmapRows.push(parseInt(bitmapLine || "0", 16) || 0);
          }
          continue;
        }
        if (inner === "ENDCHAR") {
          if (encoding >= minEncoding) {
            glyphs.set(encoding, {
              encoding,
              dwidthX: dwidthX || bbxWidth,
              bbxWidth,
              bbxHeight,
              bbxX,
              bbxY,
              bitmapRows,
            });
          }
          break;
        }
      }
    }

    return new BdfFont({ ascent, descent, defaultChar, glyphs, fallback: opts.fallback, atlasKey: opts.atlasKey });
  }

  /** Exact lookup for a single code point, with no default-char substitution. */
  private getExactGlyph(codePoint: number): Glyph | undefined {
    return this.glyphs.get(codePoint) ?? this.fallback?.getExactGlyph(codePoint);
  }

  /**
   * A scalable face for printable characters neither this font nor its fallback
   * has (emoji, other scripts, rarer symbols), instead of the default char. Its
   * glyphs are baseline-relative like BDF ones, so they share this font's
   * baseline. Set by ui-fonts.ts; resolved lazily, on the first missing character.
   */
  private glyphSourceProvider: (() => GlyphSource | null) | null = null;
  private glyphSource: GlyphSource | null | undefined;

  setGlyphSource(provider: () => GlyphSource | null): void {
    this.glyphSourceProvider = provider;
    this.glyphSource = undefined;
  }

  private sourceGlyph(codePoint: number): Glyph | undefined {
    if (!this.glyphSourceProvider || !isPrintable(codePoint)) return undefined;
    if (this.glyphSource === undefined) {
      try {
        this.glyphSource = this.glyphSourceProvider();
      } catch {
        this.glyphSource = null;
      }
    }
    return this.glyphSource?.getGlyph(codePoint);
  }

  getGlyph(codePoint: number): Glyph | undefined {
    return (
      invisibleGlyph(codePoint) ??
      this.getExactGlyph(codePoint) ??
      this.spaceGlyph(codePoint) ??
      this.sourceGlyph(codePoint) ??
      this.glyphs.get(this.defaultChar) ??
      this.glyphs.get(63) ??
      this.fallback?.getGlyph(codePoint)
    );
  }

  /** A space the face lacks (the narrow no-break space iOS puts before "AM") draws as a space, not a box. */
  private spaceGlyph(codePoint: number): Glyph | undefined {
    return codePoint >= FIRST_SPECIAL_SPACE && inRanges(codePoint, SPACE_RANGES) ? this.getExactGlyph(SPACE_CODE_POINT) : undefined;
  }

  hasGlyph(codePoint: number): boolean {
    return this.glyphs.has(codePoint) || (this.fallback?.hasGlyph(codePoint) ?? false);
  }

  measureText(text: string): number {
    const rtl = rtlRendererFor(text);
    const rtlFace = rtl?.face(this.lineHeight);
    if (rtl && rtlFace) return rtlFace.measureVisual(rtl.visual(text));
    let width = 0;
    for (const char of text) {
      width += this.getGlyph(char.codePointAt(0) ?? 32)?.dwidthX ?? 0;
    }
    return width;
  }

  /**
   * Draw text with integer advances, recording each glyph as a deferred draw
   * on the image (UiFont contract; y is the top of the line).
   */
  drawText(image: GrayImage, x: number, y: number, text: string, value: number): void {
    const rtl = rtlRendererFor(text);
    const rtlFace = rtl?.face(this.lineHeight);
    if (rtl && rtlFace) {
      // Line by line at this font's spacing, on this font's baseline.
      const lines = text.split("\n");
      for (let i = 0; i < lines.length; i++) {
        rtlFace.drawVisual(image, x, y + i * this.lineHeight + this.ascent - rtlFace.ascent, rtl.visual(lines[i]!), value);
      }
      return;
    }
    let cursorX = x;
    for (const char of text) {
      if (char === "\n") {
        cursorX = x;
        y += this.lineHeight;
        continue;
      }
      const glyph = this.getGlyph(char.codePointAt(0) ?? 32);
      if (!glyph) continue;
      image.drawGlyph(this, glyph, cursorX, y, value);
      cursorX += glyph.dwidthX;
    }
  }
}

const embeddedFonts = {
  "terminus12": "fonts/terminus/ter-u12n.bdf",
  "terminus16": "fonts/terminus/ter-u16n.bdf",
  "terminus24": "fonts/terminus/ter-u24n.bdf",
  "terminus32": "fonts/terminus/ter-u32n.bdf",
  // TerminusV is a proportional (variable-width) Terminus derivative that only
  // covers ISO-8859-1. At 12px it shares Terminus's baseline, so we fall back
  // to Terminus 12 for any code point outside Latin-1. minEncoding 32 drops
  // TerminusV's private low-encoding drawing glyphs so control code points fall
  // through to Terminus too.
  "terminusv12": "fonts/terminusv/terv12n.bdf",
} as const;
type EmbeddedFontName = keyof typeof embeddedFonts;

const fontFallbacks: Partial<Record<EmbeddedFontName, EmbeddedFontName>> = {
  terminusv12: "terminus12",
};
const fontMinEncoding: Partial<Record<EmbeddedFontName, number>> = {
  terminusv12: 32,
};

const cachedEmbeddedFonts = new Map<EmbeddedFontName, BdfFont>();

function loadEmbeddedFont(name: EmbeddedFontName): BdfFont {
  const cached = cachedEmbeddedFonts.get(name);
  if (cached) {
    return cached;
  }
  const file = knownFolders.currentApp().getFile(embeddedFonts[name]);
  const text = file.readTextSync();
  const fallbackName = fontFallbacks[name];
  const font = BdfFont.parse(text, {
    fallback: fallbackName ? loadEmbeddedFont(fallbackName) : undefined,
    minEncoding: fontMinEncoding[name],
    atlasKey: name,
  });
  cachedEmbeddedFonts.set(name, font);
  return font;
}

export function getFont(font: EmbeddedFontName): BdfFont {
  return loadEmbeddedFont(font);
}

/** Every Terminus size bundled under fonts/terminus, each in normal and bold. */
export const TERMINUS_SIZES = [12, 14, 16, 18, 20, 22, 24, 28, 32] as const;

const terminusFonts = new Map<string, BdfFont>();

/**
 * Terminus at any bundled size, normal or bold (EvenHub apps pick fonts by
 * size and weight). Null for a size that isn't bundled. The sizes the UI
 * already uses come back as the same objects getFont returns.
 */
export function getTerminusFont(size: number, bold: boolean): BdfFont | null {
  if (!(TERMINUS_SIZES as readonly number[]).includes(size)) return null;
  const name = `terminus${size}${bold ? "b" : ""}`;
  if (name in embeddedFonts) return loadEmbeddedFont(name as EmbeddedFontName);
  let font = terminusFonts.get(name);
  if (!font) {
    const text = knownFolders.currentApp().getFile(`fonts/terminus/ter-u${size}${bold ? "b" : "n"}.bdf`).readTextSync();
    font = BdfFont.parse(text, { atlasKey: name });
    terminusFonts.set(name, font);
  }
  return font;
}

let unifontArabic: BdfFont | null = null;

/** GNU Unifont's Arabic-script letters (16px pixel face, fonts/unifont): the pixel Persian face. */
export function getUnifontArabic(): BdfFont {
  if (!unifontArabic) {
    const text = knownFolders.currentApp().getFile("fonts/unifont/unifont-arabic.bdf").readTextSync();
    unifontArabic = BdfFont.parse(text, { atlasKey: "unifont-arabic" });
  }
  return unifontArabic;
}

// NOTE: the default UI font getters (getDefaultSmallFont & co.) live in
// ./ui-fonts, which resolves the user's font settings to a BdfFont or
// TtfFont. This module stays a pure BDF loader.

/**
 * The right-to-left renderer (rtl-text.ts) when `text` needs it and one is
 * registered. Read from globalThis, not imported, so this file loads on its own
 * in the node tests. The character range is rtl-text.ts's RTL_CHARS (keep in sync).
 */
function rtlRendererFor(text: string): { face(lineHeight: number): RtlFaceLike | null; visual(text: string): string } | null {
  if (!/[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.test(text)) return null;
  const renderer = (globalThis as Record<string, unknown>)["__faceclawRtlRenderer"];
  return (renderer as ReturnType<typeof rtlRendererFor>) ?? null;
}

type RtlFaceLike = {
  readonly ascent: number;
  measureVisual(text: string): number;
  drawVisual(image: unknown, x: number, y: number, text: string, value: number): void;
};
