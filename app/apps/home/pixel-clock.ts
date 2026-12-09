import { type GrayImage } from "../../graphics/image";

/** Columns and rows of one pixel-font glyph. */
const GLYPH_COLUMNS = 5;
const GLYPH_ROWS = 7;
/** The colon is one column wide. */
const COLON_COLUMNS = 1;
/** Blank columns between glyphs. */
const GLYPH_SPACING = 1;
/** The dark seam around each pixel that gives the blocky look. */
const PIXEL_SEAM = 1;
/** Pixel size bounds: below the minimum the seams swallow the digits. */
const MIN_PIXEL = 3;
const MAX_PIXEL = 16;
const LIT_VALUE = 235;

/** 5x7 digits, one string per row, "#" lit. */
const DIGITS: Record<string, readonly string[]> = {
  "0": ["#####", "#...#", "#..##", "#.#.#", "##..#", "#...#", "#####"],
  "1": ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
  "2": ["#####", "....#", "....#", "#####", "#....", "#....", "#####"],
  "3": ["#####", "....#", "....#", ".####", "....#", "....#", "#####"],
  "4": ["#...#", "#...#", "#...#", "#####", "....#", "....#", "....#"],
  "5": ["#####", "#....", "#....", "#####", "....#", "....#", "#####"],
  "6": ["#####", "#....", "#....", "#####", "#...#", "#...#", "#####"],
  "7": ["#####", "....#", "...#.", "..#..", "..#..", "..#..", "..#.."],
  "8": ["#####", "#...#", "#...#", "#####", "#...#", "#...#", "#####"],
  "9": ["#####", "#...#", "#...#", "#####", "....#", "....#", "#####"],
};
const COLON: readonly string[] = [".", "#", "#", ".", "#", "#", "."];

/** The glyphs of "H:MM" / "HH:MM" (any AM/PM suffix is left to the caller). */
function glyphsOf(time: string): Array<readonly string[]> {
  const glyphs: Array<readonly string[]> = [];
  for (const char of time) {
    if (char === ":") glyphs.push(COLON);
    else if (DIGITS[char]) glyphs.push(DIGITS[char]!);
  }
  return glyphs;
}

function columnsOf(glyphs: ReadonlyArray<readonly string[]>): number {
  const content = glyphs.reduce((sum, glyph) => sum + (glyph === COLON ? COLON_COLUMNS : GLYPH_COLUMNS), 0);
  return content + Math.max(0, glyphs.length - 1) * GLYPH_SPACING;
}

/** A clock pixel: its width, and its height (taller than wide for a tall clock). */
export type ClockPixel = { width: number; height: number };

/**
 * The pixel that fits `time` into `maxWidth` by `maxHeight`, each pixel
 * `tallness` times as tall as it is wide, or null if it can't be drawn.
 */
export function pixelClockPixel(time: string, maxWidth: number, maxHeight: number, tallness = 1): ClockPixel | null {
  const columns = columnsOf(glyphsOf(time));
  if (!columns) return null;
  const width = Math.min(MAX_PIXEL, Math.floor(maxWidth / columns), Math.floor(maxHeight / (GLYPH_ROWS * tallness)));
  return width >= MIN_PIXEL ? { width, height: Math.round(width * tallness) } : null;
}

/** The pixel size (square pixels) that fits `time` into `maxWidth` by `maxHeight`, or 0 if it can't. */
export function pixelClockPixelSize(time: string, maxWidth: number, maxHeight: number): number {
  return pixelClockPixel(time, maxWidth, maxHeight)?.width ?? 0;
}

/** Width and height the clock takes at this pixel size. */
export function pixelClockSize(time: string, pixel: number | ClockPixel): { width: number; height: number } {
  const { width, height } = typeof pixel === "number" ? { width: pixel, height: pixel } : pixel;
  return { width: columnsOf(glyphsOf(time)) * width, height: GLYPH_ROWS * height };
}

/** Draw the digits and colon of `time` as large blocky pixels, top-left at (x, y). */
export function drawPixelClock(image: GrayImage, time: string, x: number, y: number, size: number | ClockPixel): void {
  const pixel = typeof size === "number" ? { width: size, height: size } : size;
  let left = x;
  for (const glyph of glyphsOf(time)) {
    for (let row = 0; row < GLYPH_ROWS; row++) {
      const line = glyph[row]!;
      for (let column = 0; column < line.length; column++) {
        if (line[column] !== "#") continue;
        image.fillRect(left + column * pixel.width, y + row * pixel.height, pixel.width - PIXEL_SEAM, pixel.height - PIXEL_SEAM, LIT_VALUE);
      }
    }
    left += ((glyph === COLON ? COLON_COLUMNS : GLYPH_COLUMNS) + GLYPH_SPACING) * pixel.width;
  }
}
