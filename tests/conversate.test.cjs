const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, modules = {}) {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const context = { exports: {}, require: (name) => modules[name] ?? {}, console, setTimeout, clearTimeout, TextEncoder, Uint8Array, DataView, Math, JSON, Number, String, Array, Map, Set, Promise };
  context.module = { exports: context.exports };
  vm.runInNewContext(output, context, { filename: file });
  return context.module.exports;
}
const plain = (value) => JSON.parse(JSON.stringify(value));
const speakers = load('app/apps/conversate/speakers.ts');
const conversation = load('app/apps/conversate/conversation.ts');

test("Google's word_info annotations become timed words", () => {
  const words = speakers.parseWords({ steps: [{ type: 'model_output', content: [{ type: 'text', text: 'Hello world', annotations: [
    { type: 'word_info', text: 'Hello', speaker: 'spk:0', start_offset: '0.100s', end_offset: '0.400s' },
    { type: 'word_info', text: 'world', speaker: 'spk:1', start_offset: '0.500s', end_offset: '0.800s' },
  ] }] }] });
  assert.deepEqual(plain(words), [
    { text: 'Hello', speaker: 'spk:0', startMs: 100, endMs: 400 },
    { text: 'world', speaker: 'spk:1', startMs: 500, endMs: 800 },
  ]);
});

test('a piece’s speaker labels are tied to earlier ones through the overlap words', () => {
  const known = [
    { text: 'so', speaker: '0', startMs: 1000, endMs: 1200 },
    { text: 'what', speaker: '1', startMs: 2000, endMs: 2300 },
    { text: 'time?', speaker: '1', startMs: 2400, endMs: 2700 },
  ];
  // In the next piece Google calls them the other way round, plus a new voice.
  const piece = [
    { text: 'So', speaker: 'spk:1', startMs: 1100, endMs: 1300 },
    { text: 'what', speaker: 'spk:0', startMs: 2050, endMs: 2300 },
    { text: 'time', speaker: 'spk:0', startMs: 2450, endMs: 2700 },
    { text: 'hi', speaker: 'spk:2', startMs: 9000, endMs: 9200 },
  ];
  let next = 2;
  const mapping = speakers.matchSpeakers(known, piece, 3000, () => String(next++));
  assert.equal(mapping.get('spk:1'), '0');
  assert.equal(mapping.get('spk:0'), '1');
  assert.equal(mapping.get('spk:2'), '2');
});

test('consecutive words of one speaker make one line', () => {
  const lines = speakers.utterances([
    { text: 'hi', speaker: '0', startMs: 0, endMs: 1 },
    { text: 'there', speaker: '0', startMs: 2, endMs: 3 },
    { text: 'hello', speaker: '1', startMs: 4, endMs: 5 },
  ], new Map([['0', 'Me'], ['1', 'Speaker 1']]));
  assert.deepEqual(plain(lines), [{ speaker: 'Me', startMs: 0, text: 'hi there' }, { speaker: 'Speaker 1', startMs: 4, text: 'hello' }]);
});

test('the speaker pass sends a WAV, labels the loudest voice Me, and keeps pieces apart', async () => {
  const sent = [];
  const post = async (url, body) => {
    sent.push(url);
    if (url.includes('upload')) return { status: 200, text: JSON.stringify({ file: { uri: 'files/x' } }) };
    return { status: 200, text: JSON.stringify({ steps: [{ content: [{ annotations: [
      { type: 'word_info', text: 'loud', speaker: 'spk:0', start_offset: '0s', end_offset: '0.5s' },
      { type: 'word_info', text: 'quiet', speaker: 'spk:1', start_offset: '0.5s', end_offset: '1s' },
    ] }] }] }) };
  };
  const pass = new speakers.SpeakerPass(() => 'key', post);
  const pcm = new Uint8Array(32000);
  const view = new DataView(pcm.buffer);
  for (let i = 0; i < 8000; i++) view.setInt16(i * 2, i % 2 ? 20000 : -20000, true);
  for (let i = 8000; i < 16000; i++) view.setInt16(i * 2, i % 2 ? 500 : -500, true);
  pass.accept(pcm);
  const lines = plain(await pass.finish());
  assert.equal(pass.problem, '');
  assert.deepEqual(lines.map((l) => l.speaker), ['Me', 'Speaker 1']);
  assert.equal(sent.length, 2);
});

test('help is asked for after enough new speech and a pause between asks; the save has times and help', () => {
  const c = new conversation.Conversation(0);
  c.accept('hello', true, 1000);
  assert.equal(c.wantsHelp(1000), false);
  c.accept('x'.repeat(100), true, 5000);
  assert.equal(c.wantsHelp(5000), true);
  c.asked(5000);
  c.accept('y'.repeat(100), true, 8000);
  assert.equal(c.wantsHelp(8000), false, 'too soon after the last ask');
  assert.equal(c.wantsHelp(20000), true);
  c.addHelp(['Say: thanks'], 9000);
  const saved = c.savedText('Conversation');
  assert.match(saved, /\[0:01\] hello/);
  assert.match(saved, /Help shown\n\[0:09\] Say: thanks/);
});

test('speakers in a saved transcript can be renamed and merged', () => {
  const names = load('app/apps/conversate/speaker-names.ts');
  const text = '[0:01] Me: hi\n[0:02] Speaker 1: hello\n[0:05] Speaker 2: hey\n[0:07] Speaker 1: so';
  assert.deepEqual(plain(names.speakersIn(text)), [{ name: 'Me', lines: 1 }, { name: 'Speaker 1', lines: 2 }, { name: 'Speaker 2', lines: 1 }]);
  const renamed = names.renameSpeaker(text, 'Speaker 1', 'Sara');
  assert.match(renamed, /\[0:02\] Sara: hello\n/);
  assert.match(renamed, /\[0:07\] Sara: so$/);
  const merged = names.renameSpeaker(renamed, 'Speaker 2', 'Sara');
  assert.deepEqual(plain(names.speakersIn(merged)), [{ name: 'Me', lines: 1 }, { name: 'Sara', lines: 3 }]);
});
