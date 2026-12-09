const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load() {
  const store = new Map();
  const source = fs.readFileSync(path.join(__dirname, '..', 'app/ui/shell/seen-notifications.ts'), 'utf8');
  const context = { exports: {}, console, require: (name) => {
    assert.equal(name, '../../native/settings-store');
    return { getStringSetting: (key, fallback) => store.get(key) ?? fallback, setStringSetting: (key, value) => store.set(key, value) };
  } };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, context);
  return context.exports;
}

test('a notification pops up once, even when it comes back under a new id', () => {
  const { firstPopup } = load();
  const mail = { packageName: 'com.apple.mobilemail', title: 'Ana', text: 'Lunch?', when: 1_700_000_000_123 };
  assert.equal(firstPopup(mail), true);
  assert.equal(firstPopup({ ...mail, when: 1_700_000_000_456 }), false);
  assert.equal(firstPopup({ ...mail, text: 'Dinner?' }), true);
});

test('only the newest pop-ups are remembered', () => {
  const { firstPopup, MAX_REMEMBERED_POPUPS } = load();
  const note = (i) => ({ packageName: 'a', title: String(i), text: '', when: 0 });
  for (let i = 0; i <= MAX_REMEMBERED_POPUPS; i++) firstPopup(note(i));
  assert.equal(firstPopup(note(0)), true);
  assert.equal(firstPopup(note(MAX_REMEMBERED_POPUPS)), false);
});
