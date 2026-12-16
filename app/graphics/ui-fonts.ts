/**
 * The user-selectable UI fonts: resolves the font settings (chosen in the
 * Settings app's font picker) to concrete BdfFont/TtfFont instances for the
 * three UI size roles, plus the terminal's separate monospace font.
 *
 * Selections are stored as one JSON value per setting so a font/size change
 * is atomic. Resolution is cached per isolate and invalidated by the settings
 * broadcast, matching the old getDefaultSmallFont pattern (these getters are
 * called per menu row per paint).
 */
import { getFont, getTerminusFont, getUnifontArabic, TERMINUS_SIZES, type BdfFont } from "./bdffont";
import type { GrayImage, UiFont } from "./image";
import { TtfFont } from "./ttf-font";
import { bundledFontPath, ensurePreinstalledFonts, getInstalledFont, installedFontPath } from "./installed-fonts";
import { getStringSetting, onSettingsStoreChanged, setStringSetting } from "../native/settings-store";
import { GLASSES_TYPE_KEY, isRayNeoIoConfigured } from "./screen-size";
import { setRtlFaceProvider, type RtlFace } from "./rtl-text";

export type BitmapFace = "terminus" | "terminusv";

export type UiFontSelection =
  /** size and bold: Terminus only (TerminusV ships one size); absent means 12, regular. */
  | { kind: "bitmap"; face: BitmapFace; size?: number; bold?: boolean }
  | { kind: "ttf"; file: string; size: number };

export const UI_FONT_SELECTION_KEY = "display.uiFont2";
export const TERMINAL_FONT_SELECTION_KEY = "terminal.font";
/** Pre-picker setting ("terminus" | "terminusv"), read as a migration default. */
const LEGACY_UI_FONT_KEY = "display.uiFont";

/** Line-height floors for the medium/large UI font roles (bitmap: 16/24px faces). */
const MEDIUM_MIN_LINE_HEIGHT = 20;
const LARGE_MIN_LINE_HEIGHT = 26;
/** How far size can grow hunting a line-height floor before giving up. */
const MAX_SIZE_GROWTH = 48;

/**
 * Guaranteed line-height range of getDefaultSmallFont, which UI layouts may
 * rely on (getDefaultMediumFont's range follows: 16..29). The font picker
 * hides sizes outside it, and resolution falls back to the bitmap face if
 * a stored selection somehow lands outside (e.g. the font file changed).
 */
export const SMALL_FONT_MIN_LINE_HEIGHT = 8;
export const SMALL_FONT_MAX_LINE_HEIGHT = 21;

/** Terminus sizes the UI text may use (within the small font's line-height range), smallest first. */
export const TERMINUS_UI_SIZES = [12, 14, 16, 18, 20] as const;
/**
 * The Terminus sizes headings (medium) and titles (large) use beside each UI size: a
 * step or two up. Terminus fills its line far more than a smooth face does, so the
 * smooth faces' line-height floors (MEDIUM/LARGE_MIN_LINE_HEIGHT) made titles shout.
 */
const TERMINUS_MEDIUM: Record<number, number> = { 12: 16, 14: 16, 16: 18, 18: 20, 20: 22 };
const TERMINUS_LARGE: Record<number, number> = { 12: 18, 14: 20, 16: 22, 18: 24, 20: 24 };
const TERMINUS_DEFAULT_SIZE = 12;

/** Whether a small-font selection at this path+size satisfies the UI bound. */
export function uiFontSizeAllowed(path: string, size: number): boolean {
  ensurePreinstalledFonts(); // the default selection may precede any picker use
  const font = TtfFont.load(path, size);
  return (
    font !== null &&
    font.lineHeight >= SMALL_FONT_MIN_LINE_HEIGHT &&
    font.lineHeight <= SMALL_FONT_MAX_LINE_HEIGHT
  );
}

export function parseFontSelection(raw: string): UiFontSelection | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const sel = parsed as Record<string, unknown>;
    if (sel.kind === "bitmap" && (sel.face === "terminus" || sel.face === "terminusv")) {
      const size = (TERMINUS_UI_SIZES as readonly unknown[]).includes(sel.size) ? sel.size as number : undefined;
      return sel.face === "terminus" && (size || sel.bold === true)
        ? { kind: "bitmap", face: sel.face, ...(size ? { size } : {}), ...(sel.bold === true ? { bold: true } : {}) }
        : { kind: "bitmap", face: sel.face };
    }
    if (
      sel.kind === "ttf" &&
      typeof sel.file === "string" && sel.file.length > 0 &&
      typeof sel.size === "number" && Number.isFinite(sel.size) && sel.size >= 6 && sel.size <= 64
    ) {
      return { kind: "ttf", file: sel.file, size: Math.round(sel.size) };
    }
  } catch {
    // fall through
  }
  return null;
}

/**
 * The default UI font's size, which onboarding recommends: 16, or 14 on the
 * RayNeo iO, whose 540x220 screen fits fewer rows.
 */
export function defaultUiFontSize(): number {
  return isRayNeoIoConfigured() ? 14 : 16;
}

/** Default UI font when the user has never picked one: Roboto Regular at the default size (Light's hairline strokes break up on the 16-level display). */
function defaultUiFont(): UiFontSelection {
  return { kind: "ttf", file: "Roboto-Regular.ttf", size: defaultUiFontSize() };
}

export function getUiFontSelection(): UiFontSelection {
  const parsed = parseFontSelection(getStringSetting(UI_FONT_SELECTION_KEY, ""));
  if (parsed) return parsed;
  // A pre-picker-era explicit bitmap choice is honored; fresh states get the
  // bundled default.
  const legacy = getStringSetting(LEGACY_UI_FONT_KEY, "");
  if (legacy === "terminus" || legacy === "terminusv") {
    return { kind: "bitmap", face: legacy };
  }
  return defaultUiFont();
}

export function setUiFontSelection(selection: UiFontSelection): void {
  setStringSetting(UI_FONT_SELECTION_KEY, JSON.stringify(selection));
}

export function getTerminalFontSelection(): UiFontSelection {
  return parseFontSelection(getStringSetting(TERMINAL_FONT_SELECTION_KEY, "")) ?? { kind: "bitmap", face: "terminus" };
}

export function setTerminalFontSelection(selection: UiFontSelection): void {
  setStringSetting(TERMINAL_FONT_SELECTION_KEY, JSON.stringify(selection));
}

/** Human label for a selection, e.g. "Inter Light 16" or "Terminus". */
export function fontSelectionLabel(selection: UiFontSelection): string {
  if (selection.kind === "bitmap") {
    if (selection.face === "terminusv") return "TerminusV";
    return `Terminus ${selection.size ?? TERMINUS_DEFAULT_SIZE}${selection.bold ? " Bold" : ""}`;
  }
  const installed = getInstalledFont(selection.file);
  const face = installed ? `${installed.family}${installed.style ? ` ${installed.style}` : ""}` : selection.file;
  return `${face} ${selection.size}`;
}

// --- Resolution, cached per isolate ---

type UiFontRole = "small" | "medium" | "large";

/** Keys whose change re-resolves the UI fonts (the glasses type picks the default size). */
const UI_FONT_KEYS: readonly string[] = [UI_FONT_SELECTION_KEY, LEGACY_UI_FONT_KEY, GLASSES_TYPE_KEY];
/** The Persian face (dashboard-settings.ts farsiFontSetting; keep the key and values in sync). */
export const FARSI_FONT_KEY = "display.farsiFont";
export type FarsiFont = "auto" | "smooth" | "sharp" | "pixel";
/** Persian's size beside the line's other text (dashboard-settings.ts farsiSizeSetting; keep the key and values in sync). */
export const FARSI_SIZE_KEY = "display.farsiSize";
export type FarsiSize = "smaller" | "normal" | "larger";

/**
 * The three role fonts for one selection source, resolved lazily and cached
 * until a change to any of `keys` (the settings the selection reads).
 */
class RoleFonts {
  private readonly resolved = new Map<UiFontRole, UiFont>();

  constructor(
    readonly keys: readonly string[],
    private readonly selection: () => UiFontSelection,
  ) {}

  get(role: UiFontRole): UiFont {
    installInvalidation();
    const cached = this.resolved.get(role);
    if (cached) return cached;
    const font = resolveRole(this.selection(), role);
    this.resolved.set(role, font);
    return font;
  }

  clear(): void {
    this.resolved.clear();
  }
}

const roleFontSets: RoleFonts[] = [];
const uiRoleFonts = new RoleFonts(UI_FONT_KEYS, getUiFontSelection);
roleFontSets.push(uiRoleFonts);
let invalidationInstalled = false;

function installInvalidation(): void {
  if (invalidationInstalled) return;
  invalidationInstalled = true;
  onSettingsStoreChanged((key) => {
    for (const fonts of roleFontSets) {
      if (fonts.keys.includes(key)) fonts.clear();
    }
    if (key === TERMINAL_FONT_SELECTION_KEY) cachedTerminalConfig = null;
    if (key === FARSI_FONT_KEY || key === FARSI_SIZE_KEY || UI_FONT_KEYS.includes(key)) rtlFaces.clear();
  });
}

/**
 * The selection's TTF at a size grown until lineHeight reaches minLineHeight
 * (never shrunk below the picked size), or null when the file can't load.
 */
function resolveTtf(selection: UiFontSelection, minLineHeight = 0): TtfFont | null {
  if (selection.kind !== "ttf") return null;
  // The default selection can be resolved before the picker (whose listing
  // preinstalls bundled faces) has ever been opened, so make sure the
  // bundled files exist first. Cheap after the first call per isolate.
  ensurePreinstalledFonts();
  const path = installedFontPath(selection.file);
  for (let size = selection.size; size <= selection.size + MAX_SIZE_GROWTH; size++) {
    const font = TtfFont.load(path, size);
    if (!font) return null;
    if (font.lineHeight >= minLineHeight) return font;
  }
  return null;
}

function resolveRole(selection: UiFontSelection, role: UiFontRole): UiFont {
  // Enforce the guaranteed small-font range even against a stale or
  // hand-edited selection: an out-of-range selection falls back to bitmap for
  // every role (medium/large derive from small, so their documented ranges
  // follow and the roles never mix faces).
  if (selection.kind === "ttf" && uiFontSizeAllowed(installedFontPath(selection.file), selection.size)) {
    const font =
      role === "small"
        ? resolveTtf(selection)
        : resolveTtf(selection, role === "medium" ? MEDIUM_MIN_LINE_HEIGHT : LARGE_MIN_LINE_HEIGHT);
    if (font) return font;
  }
  return selection.kind === "bitmap" && selection.face === "terminus" && (selection.size || selection.bold)
    ? terminusForRole(selection.size ?? TERMINUS_DEFAULT_SIZE, selection.bold === true, role)
    : bitmapForRole(selection.kind === "bitmap" ? selection.face : "terminus", role);
}

/** Terminus at the chosen size for UI text, larger for headings and titles. */
function terminusForRole(size: number, bold: boolean, role: UiFontRole): BdfFont {
  const pick = role === "small" ? size : role === "medium" ? TERMINUS_MEDIUM[size]! : TERMINUS_LARGE[size]!;
  const font = getTerminusFont(pick, bold);
  return font ? withScalableFallback(font, bold) : bitmapForRole("terminus", role);
}

// Only the small (12px) bitmap font has a TerminusV alternative (it ships no
// larger sizes); bitmap medium/large stay Terminus, as before the picker.
function bitmapForRole(face: BitmapFace, role: UiFontRole): BdfFont {
  if (role === "medium") return withScalableFallback(getFont("terminus16"), false);
  if (role === "large") return withScalableFallback(getFont("terminus24"), false);
  return withScalableFallback(getFont(face === "terminusv" ? "terminusv12" : "terminus12"), false);
}

/**
 * Terminus has Latin, Greek, Cyrillic and common symbols only (~1,350 characters);
 * anything else (emoji, stars, other scripts) would draw as "?". Those come from
 * Roboto at the largest size that fits the Terminus line, drawn by the phone's
 * text renderer, which also falls back to the system's fonts and emoji.
 */
const BITMAP_FALLBACK_FILE = "Roboto-Regular.ttf";
const BITMAP_FALLBACK_BOLD_FILE = "Roboto-Bold.ttf";
const withFallback = new WeakSet<BdfFont>();

function withScalableFallback(font: BdfFont, bold: boolean): BdfFont {
  if (withFallback.has(font) || !(global.isAndroid || global.isIOS)) return font;
  withFallback.add(font);
  font.setGlyphSource(() => {
    const path = bundledFontPath(bold ? BITMAP_FALLBACK_BOLD_FILE : BITMAP_FALLBACK_FILE);
    for (let size = font.lineHeight; size >= RTL_FACE_MIN_SIZE; size--) {
      const ttf = TtfFont.load(path, size);
      if (!ttf) return null; // no renderer or file: no size will load
      if (ttf.ascent <= font.ascent && ttf.descent <= font.descent + 1) return ttf;
    }
    return null;
  });
  return font;
}

export function getDefaultSmallFont(): UiFont {
  return uiRoleFonts.get("small");
}
export function getDefaultMediumFont(): UiFont {
  return uiRoleFonts.get("medium");
}
export function getDefaultLargeFont(): UiFont {
  return uiRoleFonts.get("large");
}

/**
 * A per-app UI font that defaults to the Display UI font: a selection stored
 * as JSON under `storageKey`, or nothing to inherit. Its small/medium/large
 * fonts derive from the selection exactly as the UI font's roles do, with
 * the same line-height guarantees, so layouts written against
 * getDefault*Font work unchanged.
 */
export class UiFontOverride {
  private readonly fonts: RoleFonts;

  constructor(readonly storageKey: string) {
    this.fonts = new RoleFonts([storageKey, ...UI_FONT_KEYS], () => this.getSelection() ?? getUiFontSelection());
    roleFontSets.push(this.fonts);
  }

  /** The app's own selection, or null when it inherits the UI font. */
  getSelection(): UiFontSelection | null {
    return parseFontSelection(getStringSetting(this.storageKey, ""));
  }

  setSelection(selection: UiFontSelection | null): void {
    setStringSetting(this.storageKey, selection ? JSON.stringify(selection) : "");
  }

  small(): UiFont {
    return this.fonts.get("small");
  }
  medium(): UiFont {
    return this.fonts.get("medium");
  }
  large(): UiFont {
    return this.fonts.get("large");
  }
}

// --- Terminal font ---

export type TerminalFontConfig = {
  font: UiFont;
  /** Integer cell pitch; TTF glyphs are drawn per-cell at col*cellWidth. */
  cellWidth: number;
  cellHeight: number;
};

let cachedTerminalConfig: TerminalFontConfig | null = null;

/**
 * The terminal's font and cell geometry. Note grid dimensions are baked into
 * each session's handshake, so callers capture this per window at open time;
 * a settings change applies to windows opened afterwards.
 */
export function getTerminalFontConfig(): TerminalFontConfig {
  installInvalidation();
  if (cachedTerminalConfig) return cachedTerminalConfig;
  const selection = getTerminalFontSelection();
  let config: TerminalFontConfig | null = null;
  if (selection.kind === "ttf") {
    const font = resolveTtf(selection);
    // Cell pitch from a digit's advance (all advances are equal in the
    // monospace faces the picker offers), rounded to an integer grid.
    const advance = font?.getGlyph(48)?.advance ?? 0;
    if (font && advance > 0) {
      config = { font, cellWidth: Math.max(1, Math.round(advance)), cellHeight: font.lineHeight };
    }
  }
  if (!config) {
    config = { font: getFont("terminus12"), cellWidth: 6, cellHeight: 12 };
  }
  cachedTerminalConfig = config;
  return config;
}

// ---- Right-to-left text (rtl-text.ts) ------------------------------------------

/** The bundled face for Persian and Arabic: none of the UI faces has those letters. */
const RTL_FACE_FILE = "Vazirmatn-Regular.ttf";
/**
 * The sharp face: Vazirmatn Regular drawn two-level (each pixel fully on or off, no
 * soft edges). Bold with lifted edges smeared at glasses sizes; on/off pixels keep
 * strokes thin and apart. A pixel lights from 40% coverage so 1px strokes never drop out.
 */
const RTL_SHARP_FACE_FILE = "Vazirmatn-Regular.ttf";
const RTL_SHARP_GAMMA = 1;
const RTL_SHARP_THRESHOLD = 102;

/** The Persian face chosen; Auto is sharp beside a bitmap (Terminus) UI font, smooth beside a smooth one. */
function farsiFont(): Exclude<FarsiFont, "auto"> {
  const chosen = getStringSetting(FARSI_FONT_KEY, "auto") as FarsiFont;
  if (chosen === "smooth" || chosen === "sharp" || chosen === "pixel") return chosen;
  return getUiFontSelection().kind === "bitmap" ? "sharp" : "smooth";
}

/** A bitmap face as an RtlFace (its glyphs drawn in the visual order given). */
function bitmapRtlFace(font: BdfFont): RtlFace {
  const glyphs = (text: string) => Array.from(text, (ch) => font.getGlyph(ch.codePointAt(0)!)).filter((glyph) => glyph !== undefined);
  return {
    ascent: font.ascent,
    lineHeight: font.lineHeight,
    measureVisual: (text) => glyphs(text).reduce((sum, glyph) => sum + glyph.dwidthX, 0),
    drawVisual: (image, x, y, text, value) => {
      let pen = x;
      for (const glyph of glyphs(text)) {
        (image as GrayImage).drawGlyph(font, glyph, pen, y, value);
        pen += glyph.dwidthX;
      }
    },
  };
}
/** Smallest pixel size tried when fitting the face to a line height. */
const RTL_FACE_MIN_SIZE = 6;
/**
 * How much taller than the line Vazirmatn's own line may be. Its ascent and descent leave
 * room for stacked marks that ordinary text rarely has (1.56 em against Roboto's 1.17), so
 * fitting it into the line drew Persian about a quarter smaller than the Latin beside it,
 * thin enough to read as one joined stroke. It shares the line's baseline (drawText).
 */
const RTL_FACE_LINE_SHARE: Record<FarsiSize, number> = { smaller: 1.15, normal: 1.3, larger: 1.5 };

function farsiLineShare(): number {
  const chosen = getStringSetting(FARSI_SIZE_KEY, "normal") as FarsiSize;
  return RTL_FACE_LINE_SHARE[chosen] ?? RTL_FACE_LINE_SHARE.normal;
}

/**
 * Unifont comes in one size (16px): it draws Persian only where that is about the size asked
 * for; anywhere else (big text, Smaller or Larger) the Sharp face does, at the right size,
 * since doubling Unifont's pixels drew Persian far too large.
 */
const PIXEL_FIT = { min: 0.8, max: 1.4 } as const;
let pixelFace: BdfFont | null = null;

/**
 * Unifont's Persian, with every other character (digits, Latin, punctuation, emoji)
 * borrowed from Terminus of the same height, so a Persian line drops nothing.
 */
function pixelPersianFont(): BdfFont {
  if (pixelFace) return pixelFace;
  const font = getUnifontArabic();
  const height = font.lineHeight;
  font.setGlyphSource(() => {
    const size = [...TERMINUS_SIZES].reverse().find((candidate) => candidate <= height) ?? TERMINUS_SIZES[0];
    const terminus = getTerminusFont(size, false);
    return terminus ? withScalableFallback(terminus, false) : null;
  });
  pixelFace = font;
  return font;
}

const rtlFaces = new Map<number, RtlFace | null>();

/** Vazirmatn at the largest size whose line fits RTL_FACE_LINE_SHARE of `lineHeight`. */
function rtlFaceFor(lineHeight: number): RtlFace | null {
  const cached = rtlFaces.get(lineHeight);
  if (cached !== undefined) return cached;
  let face: RtlFace | null = null;
  let kind = global.isAndroid || global.isIOS ? farsiFont() : "smooth";
  const room = Math.floor(lineHeight * farsiLineShare());
  if (kind === "pixel") {
    const fit = room / getUnifontArabic().lineHeight;
    if (fit >= PIXEL_FIT.min && fit <= PIXEL_FIT.max) face = bitmapRtlFace(pixelPersianFont());
    else kind = "sharp";
  }
  if (!face && (global.isAndroid || global.isIOS)) {
    const path = bundledFontPath(kind === "sharp" ? RTL_SHARP_FACE_FILE : RTL_FACE_FILE);
    for (let size = room; size >= RTL_FACE_MIN_SIZE && !face; size--) {
      const font = kind === "sharp" ? TtfFont.load(path, size, RTL_SHARP_GAMMA, RTL_SHARP_THRESHOLD) : TtfFont.load(path, size);
      if (!font) break; // missing file or no renderer: no size will load
      if (font.lineHeight <= room) {
        face = {
          ascent: font.ascent,
          lineHeight: font.lineHeight,
          measureVisual: (text) => font.measureVisual(text),
          drawVisual: (image, x, y, text, value) => font.drawVisual(image as GrayImage, x, y, text, value),
        };
      }
    }
  }
  rtlFaces.set(lineHeight, face);
  return face;
}

setRtlFaceProvider(rtlFaceFor);
