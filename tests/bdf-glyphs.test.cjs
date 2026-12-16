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


test('spaces and invisible marks a face lacks are never drawn as boxes', () => {
  const font = BdfFont.parse(appFile('fonts/unifont/unifont-arabic.bdf'));
  const space = font.getGlyph(32);
  for (const cp of [0x00a0, 0x2009, 0x202f, 0x3000]) assert.equal(font.getGlyph(cp), space, cp.toString(16));
  for (const cp of [0x200b, 0x200d, 0x200f, 0xfe0f, 0xfeff]) assert.equal(font.getGlyph(cp).dwidthX, 0, cp.toString(16));
});
