const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'app/apps/home/pixel-clock.ts'), 'utf8');
  const context = { exports: {}, require: () => ({}) };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, context);
  return context.exports;
}

test('the pixel clock grows to fit the left half and draws blocky digits', () => {
  const { pixelClockPixelSize, pixelClockSize, drawPixelClock } = load();
  // "12:45": four 5-column digits, a 1-column colon and four gaps = 25 columns.
  assert.equal(pixelClockPixelSize('12:45', 300, 200), 12);
  assert.deepEqual({ ...pixelClockSize('12:45', 12) }, { width: 300, height: 84 });
  assert.equal(pixelClockPixelSize('12:45', 300, 49), 7, 'height-bound');
  assert.equal(pixelClockPixelSize('12:45', 40, 200), 0, 'too narrow to draw');

  const rects = [];
  drawPixelClock({ fillRect: (x, y, w, h) => rects.push([x, y, w, h]) }, '1:0', 0, 0, 4);
  assert.ok(rects.every(([, , w, h]) => w === 3 && h === 3), 'each pixel has a seam');
  // "1" has 10 lit pixels, the colon 4, "0" 23.
  assert.equal(rects.length, 10 + 4 + 23);
  assert.ok(rects.some(([x]) => x >= (5 + 1 + 1 + 1) * 4), 'the 0 starts after the 1, a gap, the colon and a gap');
});
