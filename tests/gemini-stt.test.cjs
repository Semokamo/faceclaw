const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, modules = {}) {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const context = { exports: {}, require: (name) => modules[name] ?? {}, console, setTimeout, clearTimeout };
  context.module = { exports: context.exports };
  vm.runInNewContext(output, context, { filename: file });
  return context.module.exports;
}
const plain = (value) => JSON.parse(JSON.stringify(value));

function harness() {
  const sent = [];
  let listener = null;
  const gemini = load('app/native/gemini-stt.ts', {
    './cloud-stt': { CLOUD_STT_SAMPLE_RATE: 16000, encodeBase64: (bytes) => Buffer.from(bytes).toString('base64') },
    './socket': { openSocket: (url, l) => { listener = l; sent.url = url; return { sendText: (t) => { sent.push(JSON.parse(t)); return true; }, close: () => {} }; } },
  });
  const events = [];
  const client = new gemini.GeminiSttClient({ apiKey: 'k', language: '', onStatus() {}, onError: (e) => events.push({ error: e }), onTranscript: (t) => events.push(plain(t)), onDisconnected: (m) => events.push({ disconnected: m }) });
  return { gemini, client, sent, events, server: () => listener };
}

test('setup asks Gemini Transcribe Live for English and Farsi unless told a language', () => {
  const { gemini } = harness();
  const setup = plain(gemini.geminiSetup(''));
  assert.equal(setup.setup.model, 'models/gemini-transcribe-live-1');
  assert.deepEqual(setup.setup.inputAudioTranscription.languageCodes, ['en-US', 'fa-IR']);
  assert.deepEqual(plain(gemini.geminiSetup('fa')).setup.inputAudioTranscription.languageCodes, ['fa-IR']);
});

test('audio waits for setupComplete, goes in 100 ms pieces, and partial then final text arrive', () => {
  const { client, sent, events, server } = harness();
  client.start();
  assert.match(sent.url, /BidiGenerateContent\?key=k$/);
  server().onOpen();
  client.acceptPcm(new Uint8Array(4000));
  assert.equal(sent.length, 1);
  server().onTextMessage(JSON.stringify({ setupComplete: {} }));
  assert.equal(sent.length, 2);
  assert.equal(sent[1].realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');
  assert.equal(Buffer.from(sent[1].realtimeInput.audio.data, 'base64').length, 3200);
  server().onTextMessage(JSON.stringify({ serverContent: { interimInputTranscription: { text: 'hel' } } }));
  server().onTextMessage(JSON.stringify({ serverContent: { inputTranscription: { text: 'hello there' } } }));
  assert.deepEqual(events, [{ text: 'hel', isFinal: false }, { text: 'hello there', isFinal: true, paragraphBreakAfter: true }]);
});

test('push-to-talk ends the audio stream and delivers what was heard as one final', async () => {
  const { client, sent, events, server } = harness();
  client.start();
  server().onOpen();
  server().onTextMessage(JSON.stringify({ setupComplete: {} }));
  client.acceptPcm(new Uint8Array(100));
  client.finish();
  assert.deepEqual(sent.at(-1), { realtimeInput: { audioStreamEnd: true } });
  server().onTextMessage(JSON.stringify({ serverContent: { inputTranscription: { text: 'one' } } }));
  server().onTextMessage(JSON.stringify({ serverContent: { inputTranscription: { text: 'two' } } }));
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.deepEqual(events.at(-1), { text: 'one two', isFinal: true });
});

test('a close before setup (no credits, refused key) stops with the reason; a later close reconnects', () => {
  const refused = harness();
  refused.client.start();
  refused.server().onOpen();
  refused.server().onClosed(1011, 'Your prepayment credits are depleted.');
  assert.deepEqual(refused.events, [{ error: 'Gemini: Your prepayment credits are depleted.' }]);
  const dropped = harness();
  dropped.client.start();
  dropped.server().onOpen();
  dropped.server().onTextMessage(JSON.stringify({ setupComplete: {} }));
  dropped.server().onClosed(1011, 'Internal error');
  assert.match(dropped.events[0].disconnected, /Internal error/);
});
