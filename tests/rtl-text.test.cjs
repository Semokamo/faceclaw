const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(file) {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const context = { exports: {}, require: () => ({}), console };
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, context, { filename: file });
  return context.exports;
}

const { shapeArabic, visualLine, containsRtl, isRtlParagraph } = load('app/graphics/rtl-text.ts');
const hex = (text) => Array.from(text, (ch) => ch.codePointAt(0).toString(16));

test('Latin text passes through untouched', () => {
  assert.equal(containsRtl('Hello, world 123'), false);
  assert.equal(visualLine('Hello, world 123'), 'Hello, world 123');
});

test('Persian letters take joined forms: سلام', () => {
  // س initial, ل medial... ل + ا is the lam-alef ligature (final, joined to س), م isolated.
  assert.deepEqual(hex(shapeArabic('سلام')), ['feb3', 'fefc', 'fee1']);
});

test('Persian-only letters: پ چ ژ ک گ ی shape too', () => {
  // کتاب: ک initial, ت medial, ا final, ب isolated (ا does not join forward).
  assert.deepEqual(hex(shapeArabic('کتاب')), ['fb90', 'fe98', 'fe8e', 'fe8f']);
  // گل: گ initial, ل final.
  assert.deepEqual(hex(shapeArabic('گل')), ['fb94', 'fede']);
  // پی: پ initial, ی final.
  assert.deepEqual(hex(shapeArabic('پی')), ['fb58', 'fbfd']);
  // ژ is right-joining: isolated at the start.
  assert.deepEqual(hex(shapeArabic('ژ')), ['fb8a']);
});

test('ZWNJ breaks joining and disappears: می‌خواهم', () => {
  const shaped = shapeArabic('می‌خواهم');
  assert.ok(!shaped.includes('‌'));
  // ی is final (joined to م) and خ is initial: the ZWNJ stopped ی joining forward.
  assert.deepEqual(hex(shaped).slice(0, 3), ['fee3', 'fbfd', 'fea7']);
});

test('a right-to-left line is reversed for left-to-right drawing', () => {
  assert.equal(isRtlParagraph('سلام دنیا'), true);
  const visual = visualLine('سلام دنیا');
  // The last word comes first on the left; letters inside each word reversed.
  assert.equal(visual, Array.from(shapeArabic('سلام دنیا')).reverse().join(''));
});

test('numbers and Latin words keep their order inside Persian', () => {
  const visual = visualLine('ساعت 10:30 با Ali');
  assert.ok(visual.includes('10:30'), visual);
  assert.ok(visual.includes('Ali'), visual);
  // Ali (read last) sits at the far left.
  assert.ok(visual.startsWith('Ali'), visual);
});

test('brackets mirror in right-to-left text', () => {
  const visual = visualLine('(سلام)');
  assert.equal(visual[0], '(');
  assert.equal(visual.at(-1), ')');
});

test('a Persian word inside an English sentence stays in place, reversed', () => {
  const visual = visualLine('Hi سلام!');
  assert.ok(visual.startsWith('Hi '), visual);
  assert.ok(visual.endsWith('!'), visual);
});

test('multiple lines are reordered one by one', () => {
  const visual = visualLine('سلام\nدنیا');
  assert.equal(visual.split('\n').length, 2);
});
