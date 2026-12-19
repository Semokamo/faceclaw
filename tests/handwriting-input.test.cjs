const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Timers run only when a test says so (runTimers): the language tap waits for a double tap.
const timers = new Map();
let nextTimer = 1;
function runTimers() {
  for (const [id, fn] of [...timers]) { timers.delete(id); fn(); }
}
function load(file, modules = {}) {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const context = { exports: {}, require: (name) => modules[name] ?? {}, console, Intl,
    setTimeout: (fn) => { const id = nextTimer++; timers.set(id, fn); return id; }, clearTimeout: (id) => timers.delete(id) };
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, context, { filename: file });
  return context.exports;
}

/** A stand-in for the dialog menu: rows plus a highlight that scrolls. */
function fakeMenu(rows, selected) {
  return {
    rows, selected,
    setItems(next, index) { this.rows = next; if (index !== undefined) this.selected = index; },
    get selectedItem() { return this.rows[this.selected]; },
    async handleInput(event) {
      if (event.type === 'scroll-down') this.selected = Math.min(this.rows.length - 1, this.selected + 1);
      if (event.type === 'scroll-up') this.selected = Math.max(0, this.selected - 1);
      return true;
    },
  };
}

const painted = [];
const finglish = load('app/ui/shell/finglish.ts');
const composer = load('app/ui/shell/handwriting-composer.ts', { './finglish': finglish });
let indexDoubleTap = false;
const { HandwritingInputLayer, dropLastCharacter } = load('app/ui/shell/handwriting-input.ts', {
  '../band-gesture': { isIndexDoubleTap: (event) => event.type === 'double-click' && indexDoubleTap },
  './handwriting-composer': composer,
  './input-dialog': {
    createInputDialogMenu: fakeMenu,
    paintInputDialog: (_image, content) => painted.push(content),
  },
});
const read = (name) => fs.readFileSync(path.join(__dirname, '..', 'app/assets/dict', name), 'utf8');
const wordLists = (() => {
  let en, fa;
  return {
    english: () => (en ??= composer.EnglishDictionary.parse(read('en.txt'))),
    persian: () => (fa ??= finglish.PersianDictionary.parse(read('fa.txt'))),
  };
})();

function fixture({ startProblem = null, defaultTargetIndex = 1, saved = { farsi: false, autocorrect: true } } = {}) {
  const log = [];
  let listener = null;
  const source = {
    name: 'Neural Band',
    start(l) { log.push('start'); listener = l; return startProblem; },
    setText(text) { log.push(`setText:${JSON.stringify(text)}`); },
    stop() { log.push('stop'); },
  };
  const sent = [];
  const savedPreferences = [];
  const layer = new HandwritingInputLayer({
    actions: { requestRender: () => {} },
    source,
    onClosed: () => log.push('closed'),
    dismiss: () => { log.push('dismiss'); layer.onRemoved(); },
    sendTargets: [
      { id: 'assistant', label: 'Send to Assistant', onSend: (text) => sent.push(['assistant', text]) },
      { id: 'app', label: 'Send to Telegram', onSend: (text) => sent.push(['app', text]) },
    ],
    defaultTargetIndex,
    wordLists,
    preferences: { load: () => saved, save: (p) => savedPreferences.push({ ...p }) },
  });
  const input = (type, { index = false } = {}) => {
    indexDoubleTap = index;
    return layer.handleInput({ type, timestampMs: 0, source: 'watch' }, {});
  };
  const status = () => { painted.length = 0; layer.paint({}, () => ({})); return painted[0]; };
  const writeLetters = (word) => { for (const ch of word) listener.symbol(ch.charCodeAt(0) - 97, ch, null); };
  const writeSymbol = (index, symbol) => listener.symbol(index, symbol, null);
  return { layer, log, sent, input, status, savedPreferences, writeLetters, writeSymbol,
    write: (text) => listener.text(text), phase: (p, m) => listener.phase(p, m), hold: () => listener.middleHold(), indexHold: () => listener.indexHold() };
}

test('the dialog starts the source, follows its phase and shows what is written', () => {
  const h = fixture();
  assert.deepEqual(h.log, ['start']);
  assert.match(h.status().status, /Starting the Neural Band/);
  h.phase('ready', '');
  assert.equal(h.status().title, 'Write · English · Auto');
  assert.equal(h.status().status, '');
  h.write('hello');
  assert.equal(h.status().text, 'hello');
  h.phase('stopped', 'Handwriting stopped: the band model stopped sending samples');
  assert.match(h.status().status, /stopped sending samples/);
});

test('an index hold opens the options, the send target first; a tap there sends the trimmed text and stops the source', () => {
  const h = fixture();
  h.write('  ls -la \n');
  h.indexHold();
  assert.equal(h.status().title, 'Options');
  h.input('click');
  assert.deepEqual(h.sent, [['app', 'ls -la']]);
  assert.deepEqual(h.log, ['start', 'dismiss', 'stop', 'closed']);
  h.input('click');
  assert.equal(h.sent.length, 1);
});

test('back (or another index hold) from the options returns to writing; Discard closes', () => {
  const h = fixture();
  h.write('draft');
  h.indexHold();
  h.input('double-click');
  assert.equal(h.status().title, 'Write · English · Auto');
  h.indexHold();
  h.indexHold();
  assert.equal(h.status().title, 'Write · English · Auto');
  h.indexHold();
  // Send x2, Write Farsi, Capital letter, Keep writing, Discard.
  for (let i = 0; i < 4; i++) h.input('scroll-down');
  h.input('click');
  assert.deepEqual(h.sent, []);
  // Each return to writing hands the band the text as it is (what it saw meanwhile was dropped).
  assert.deepEqual(h.log, ['start', 'setText:"draft"', 'setText:"draft"', 'dismiss', 'stop', 'closed']);
});

test('nothing written while the options are open is kept', () => {
  const h = fixture();
  h.write('draft');
  h.indexHold();
  h.write('draftxyz');
  h.indexHold();
  assert.equal(h.status().text, 'draft');
});

test('a middle tap closes; with nothing written the options start past the send rows', () => {
  const h = fixture();
  h.input('double-click');
  assert.deepEqual(h.log, ['start', 'dismiss', 'stop', 'closed']);
  const off = fixture();
  off.layer.onRemoved();
  assert.deepEqual(off.log, ['start', 'stop', 'closed']);
  const empty = fixture();
  empty.indexHold();
  empty.input('click');
  assert.match(empty.status().status, /Farsi/, 'the first live row is Write Farsi');
});

test('index double tap switches autocorrect, a tap opens the options, middle hold switches English and Finglish; all kept', () => {
  const h = fixture();
  h.phase('ready', '');
  h.hold();
  assert.equal(h.status().status, 'Farsi');
  assert.equal(h.status().title, 'Write · Farsi · Auto');
  // A tap then an index double tap is that double tap: Auto switches, no options open.
  h.input('click');
  h.input('double-click', { index: true });
  runTimers();
  assert.equal(h.status().status, 'Auto off');
  assert.equal(h.status().title, 'Write · Farsi · Auto off');
  assert.deepEqual(h.savedPreferences.at(-1), { farsi: true, autocorrect: false });
  // A tap on its own opens the options.
  h.input('click');
  runTimers();
  assert.equal(h.status().title, 'Options');
  assert.deepEqual(h.log, ['start']);
});

test('two quick index taps count as the double tap: Auto switches, no options', () => {
  const h = fixture();
  h.phase('ready', '');
  h.input('click');
  h.input('click');
  runTimers();
  assert.equal(h.status().title, 'Write · English · Auto off');
});

test('Capital letter makes the next written letter a capital, once', () => {
  const h = fixture();
  h.phase('ready', '');
  h.writeLetters('a');
  h.indexHold();
  // From the default target (Send to Telegram): Write Farsi, then Capital letter.
  h.input('scroll-down');
  h.input('scroll-down');
  h.input('click');
  h.writeLetters('bc');
  assert.equal(h.status().text, 'aBc');
});

test('written letters become words: Finglish turns into Persian, swipe up undoes it; swipes move the caret', () => {
  const h = fixture({ saved: { farsi: true, autocorrect: true } });
  h.writeLetters('salam');
  assert.equal(h.status().text, 'salam');
  h.writeSymbol(96, '▁');
  assert.equal(h.status().text, 'سلام ');
  assert.match(h.status().hint, /salam/);
  h.input('swipe-up');
  assert.equal(h.status().text, 'salam ');
  h.input('swipe-left');
  h.input('swipe-left');
  assert.equal(h.status().text, 'sala|m ', 'swipes move the caret, they do not erase');
  h.writeSymbol(94, '⌫');
  assert.equal(h.status().text, 'sal|m ');
  h.input('swipe-down');
  assert.ok(h.status().text.includes('\n'));
});

test('a source that cannot start says why', () => {
  const h = fixture({ startProblem: 'Connect the Neural Band first.' });
  assert.equal(h.status().status, 'Connect the Neural Band first.');
});

test('erasing drops whole characters', () => {
  assert.equal(dropLastCharacter('ab'), 'a');
  assert.equal(dropLastCharacter('é'), '');
  assert.equal(dropLastCharacter('👍🏽'), '');
  assert.equal(dropLastCharacter(''), '');
});
