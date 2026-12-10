const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, modules = {}) {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const context = { exports: {}, console, require: (name) => modules[name] ?? {} };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, context);
  return context.exports;
}

const finglish = load('app/ui/shell/finglish.ts');
const composer = load('app/ui/shell/handwriting-composer.ts', { './finglish': finglish });
const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'app/assets/dict', name), 'utf8');
const persian = finglish.PersianDictionary.parse(read('fa.txt'));
const english = composer.EnglishDictionary.parse(read('en.txt'));
const lists = { english: () => english, persian: () => persian };
const plain = (word) => Array.from(word, (ch) => ({ ch, odds: null }));

test('Finglish words become Persian, as in the prototype', () => {
  const cases = { salam: 'سلام', khoobi: 'خوبی', lotfan: 'لطفا', mikham: 'میخام', merci: 'مرسی', doostet: 'دوستت', ketabha: 'کتابها', chetori: 'چطوری', daram: 'دارم' };
  for (const [latin, expected] of Object.entries(cases)) {
    assert.equal(finglish.toFarsi(persian, plain(latin)).replace(/‌/g, ''), expected, latin);
  }
});

test('autocorrect fixes a misread letter using the band\'s odds, and leaves real words alone', () => {
  const odds = (best, second) => { const o = new Array(26).fill(0.001); o[best.charCodeAt(0) - 97] = 0.6; o[second.charCodeAt(0) - 97] = 0.35; return o; };
  // "hellp": the last letter was read as p but o was close behind.
  const letters = [...plain('hell'), { ch: 'p', odds: odds('p', 'o') }];
  assert.equal(composer.autocorrectWord(english, letters), 'hello');
  assert.equal(composer.autocorrectWord(english, plain('hello')), null);
});

test('words end on space: corrected, convertible to Persian, and undoable', () => {
  const c = new composer.HandwritingComposer(lists, true, true);
  for (const ch of 'salam') c.addSymbol(ch.charCodeAt(0) - 97, ch, null);
  assert.equal(c.text, 'salam', 'the word stays Latin while it is being written');
  c.addSymbol(composer.HandwritingSymbol.SPACE, '▁', null);
  assert.equal(c.text, 'سلام ');
  assert.equal(c.undoFix(), true);
  assert.equal(c.text, 'salam ');
  c.farsi = false;
  c.backspace();
  c.backspace();
  assert.equal(c.text, 'sala', 'backspace reopens the word');
  c.addSymbol(composer.HandwritingSymbol.SPACE, '▁', null);
  c.addSymbol(composer.HandwritingSymbol.SPACE, '▁', null);
  assert.equal(c.text.endsWith('  '), false, 'no double spaces');
  c.addSymbol(composer.HandwritingSymbol.ZERO, '0', null);
  assert.ok(c.text.endsWith('0'), 'a 0 on its own stays a digit');
});

test('erasing into a Persian word turns it back into its letters until it is finished again', () => {
  const c = new composer.HandwritingComposer(lists, true, true);
  const write = (word) => { for (const ch of word) c.addSymbol(ch.charCodeAt(0) - 97, ch, null); };
  write('salam');
  c.space();
  assert.equal(c.text, 'سلام ');
  c.backspace();
  assert.equal(c.text, 'سلام', 'the space goes first');
  c.backspace();
  assert.equal(c.text, 'sala', 'then the word is letters again, minus the last');
  write('m');
  c.space();
  assert.equal(c.text, 'سلام ');
});

test('the caret moves without erasing; letters go in at the caret', () => {
  const c = new composer.HandwritingComposer(lists, false, false);
  const write = (word) => { for (const ch of word) c.addSymbol(ch.charCodeAt(0) - 97, ch, null); };
  write('hllo');
  c.space();
  write('there');
  assert.equal(c.text, 'hllo there');
  for (let i = 0; i < 9; i++) c.moveCaret(-1);
  assert.equal(c.text, 'hllo there', 'moving never erases');
  assert.equal(c.caret.index, 1);
  write('e');
  assert.equal(c.text, 'hello there');
  for (let i = 0; i < 20; i++) c.moveCaret(1);
  assert.equal(c.caret.atEnd, true);
  c.backspace();
  assert.equal(c.text, 'hello ther');
});

test('moving into a Persian word shows its letters; leaving converts it again', () => {
  const c = new composer.HandwritingComposer(lists, true, true);
  const write = (word) => { for (const ch of word) c.addSymbol(ch.charCodeAt(0) - 97, ch, null); };
  write('salam');
  c.space();
  c.moveCaret(-1);
  c.moveCaret(-1);
  assert.equal(c.text, 'salam ');
  c.moveCaret(1);
  c.moveCaret(1);
  assert.equal(c.text, 'سلام ');
});
