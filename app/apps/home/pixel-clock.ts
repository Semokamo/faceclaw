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
const MAX_PIXEL = 14;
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

/** The pixel size that fits `time` into `maxWidth` by `maxHeight`, or 0 if it can't. */
export function pixelClockPixelSize(time: string, maxWidth: number, maxHeight: number): number {
  const columns = columnsOf(glyphsOf(time));
  if (!columns) return 0;
  const size = Math.min(MAX_PIXEL, Math.floor(maxWidth / columns), Math.floor(maxHeight / GLYPH_ROWS));
  return size >= MIN_PIXEL ? size : 0;
}

/** Width and height the clock takes at this pixel size. */
export function pixelClockSize(time: string, pixel: number): { width: number; height: number } {
  return { width: columnsOf(glyphsOf(time)) * pixel, height: GLYPH_ROWS * pixel };
}

/** Draw the digits and colon of `time` as large blocky pixels, top-left at (x, y). */
export function drawPixelClock(image: GrayImage, time: string, x: number, y: number, pixel: number): void {
  let left = x;
  for (const glyph of glyphsOf(time)) {
    for (let row = 0; row < GLYPH_ROWS; row++) {
      const line = glyph[row]!;
      for (let column = 0; column < line.length; column++) {
        if (line[column] !== "#") continue;
        image.fillRect(left + column * pixel, y + row * pixel, pixel - PIXEL_SEAM, pixel - PIXEL_SEAM, LIT_VALUE);
      }
    }
    left += ((glyph === COLON ? COLON_COLUMNS : GLYPH_COLUMNS) + GLYPH_SPACING) * pixel;
  }
}
