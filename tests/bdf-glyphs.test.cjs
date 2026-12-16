const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loader } = require('./helpers/load-typescript.cjs');

const appFile = (file) => fs.readFileSync(path.join(__dirname, '..', 'app', file), 'utf8');
const { BdfFont } = loader({}, {
  '@nativescript/core': { knownFolders: { currentApp: () => ({ getFile: (file) => ({ readTextSync: () => appFile(file) }) }) } },
})('app/graphics/bdffont.ts');

const inked = (glyph) => glyph.bitmapRows.some((row) => row !== 0);

test('the Pixel Persian face (Unifont) has ink: keyword lines ending in a space still parse', () => {
  const font = BdfFont.parse(appFile('fonts/unifont/unifont-arabic.bdf'));
  // س initial, the lam-alef ligature, م isolated (سلام).
  for (const codePoint of [0xfeb3, 0xfefc, 0xfee1]) assert.ok(inked(font.getGlyph(codePoint)), codePoint.toString(16));
  const spaced = BdfFont.parse('FONT_ASCENT 1\nFONT_DESCENT 0\nSTARTCHAR A \nENCODING 65 \nDWIDTH 2 0 \nBBX 1 1 0 0 \nBITMAP \n80\nENDCHAR \n');
  assert.deepEqual([...spaced.getGlyph(65).bitmapRows], [0x80]);
});

test('Terminus borrows characters it lacks (emoji, stars) from its glyph source, never controls', () => {
  const font = BdfFont.parse(appFile('fonts/terminus/ter-u16n.bdf'));
  const asked = [];
  const borrowed = { encoding: 0x2605, dwidthX: 9, bbxWidth: 1, bbxHeight: 1, bbxX: 0, bbxY: 0, bitmapRows: [], coverage: new Uint8Array([15]) };
  font.setGlyphSource(() => ({ getGlyph: (codePoint) => { asked.push(codePoint); return borrowed; } }));
  assert.equal(font.getGlyph(0x2605), borrowed); // ★ is not in Terminus
  assert.equal(font.getGlyph(65).encoding, 65); // its own letters stay its own
  assert.notEqual(font.getGlyph(0x9), borrowed); // a tab is never borrowed
  assert.deepEqual(asked, [0x2605]);
  assert.equal(font.measureText('a★'), font.getGlyph(97).dwidthX + 9);
});

test('the Pixel Persian face doubles pixel for pixel for big text', () => {
  const font = BdfFont.parse(appFile('fonts/unifont/unifont-arabic.bdf'));
  const big = font.scaled(2);
  assert.deepEqual([big.ascent, big.lineHeight], [font.ascent * 2, font.lineHeight * 2]);
  const small = font.getGlyph(0xfeb3);
  const glyph = big.getGlyph(0xfeb3);
  assert.deepEqual([glyph.bbxWidth, glyph.bbxHeight, glyph.dwidthX, glyph.bbxY], [small.bbxWidth * 2, small.bbxHeight * 2, small.dwidthX * 2, small.bbxY * 2]);
  const pixel = (g, x, y) => ((g.bitmapRows[y] >> (Math.ceil(g.bbxWidth / 8) * 8 - 1 - x)) & 1) === 1;
  for (let y = 0; y < small.bbxHeight; y++) for (let x = 0; x < small.bbxWidth; x++) {
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) assert.equal(pixel(glyph, x * 2 + dx, y * 2 + dy), pixel(small, x, y), `${x},${y}`);
  }
});
