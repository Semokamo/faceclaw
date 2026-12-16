const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');

const wav = loader({ DataView })('app/apps/recorder/wav.ts');

test('a recording\'s WAV header describes 16 kHz mono PCM16 and its sizes', () => {
  const header = wav.wavHeader(32000);
  const text = (from, to) => String.fromCharCode(...header.slice(from, to));
  const view = new DataView(header.buffer);
  assert.equal(header.length, 44);
  assert.equal(text(0, 4), 'RIFF');
  assert.equal(view.getUint32(4, true), 36 + 32000);
  assert.equal(text(8, 16), 'WAVEfmt ');
  assert.equal(view.getUint16(22, true), 1); // mono
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint32(28, true), 32000); // bytes a second
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(text(36, 40), 'data');
  assert.equal(view.getUint32(40, true), 32000);
  // One second of audio, from the file's size.
  assert.equal(wav.wavSeconds(44 + 32000), 1);
  assert.equal(wav.wavSeconds(10), 0);
});

test('the meter: silence is 0, full scale is 1, speech-level sound in between', () => {
  const pcm = (value) => { const bytes = new Uint8Array(200); const view = new DataView(bytes.buffer); for (let i = 0; i < 100; i++) view.setInt16(i * 2, value, true); return bytes; };
  assert.equal(wav.pcmLevel(pcm(0)), 0);
  assert.ok(Math.abs(wav.pcmLevel(pcm(-32768)) - 1) < 1e-9);
  const quiet = wav.pcmLevel(pcm(1000));
  assert.ok(quiet > 0.1 && quiet < 0.5, String(quiet));
});
