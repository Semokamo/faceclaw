const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '..', 'app/apps/telegram/ogg-opus.ts'), 'utf8');
const context = { exports: {}, Uint8Array, DataView, BigInt, String };
vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, context);
const { oggOpusToCaf, oggPackets, opusPacketSamples } = context.exports;

/** One Ogg page holding these packets. */
function page(packets) {
  const lacing = [];
  for (const packet of packets) {
    let left = packet.length;
    while (left >= 255) { lacing.push(255); left -= 255; }
    lacing.push(left);
  }
  const header = new Uint8Array(27);
  header.set([0x4f, 0x67, 0x67, 0x53]);
  header[26] = lacing.length;
  return Buffer.concat([header, Uint8Array.from(lacing), ...packets]);
}

const head = Buffer.concat([Buffer.from('OpusHead'), Uint8Array.from([1, 1, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0, 0])]);
const tags = Buffer.from('OpusTags\0\0\0\0\0\0\0\0');
// TOC 0x78: config 15 (hybrid 20 ms), one frame: 960 samples.
const audio = (size) => Buffer.concat([Uint8Array.from([0x78]), new Uint8Array(size - 1).fill(7)]);

test('Opus packet lengths come from the TOC byte', () => {
  assert.equal(opusPacketSamples(Uint8Array.from([0x78])), 960);
  assert.equal(opusPacketSamples(Uint8Array.from([0x79])), 1920);
  assert.equal(opusPacketSamples(Uint8Array.from([0xfb, 3])), 3 * 960);
});

test('Ogg packets join across lacing values of 255', () => {
  const file = Buffer.concat([page([head]), page([tags]), page([audio(300), audio(20)])]);
  const packets = oggPackets(file);
  assert.deepEqual(Array.from(packets, (p) => p.length), [head.length, tags.length, 300, 20]);
});

test('an Ogg Opus file becomes a CAF file of the same packets', () => {
  const file = Buffer.concat([page([head]), page([tags]), page([audio(300), audio(20), audio(40)])]);
  const caf = Buffer.from(oggOpusToCaf(file));
  assert.equal(caf.subarray(0, 4).toString(), 'caff');
  assert.equal(caf.subarray(8, 12).toString(), 'desc');
  assert.equal(caf.readDoubleBE(20), 48000);
  assert.equal(caf.subarray(28, 32).toString(), 'opus');
  assert.equal(caf.readUInt32BE(40), 960, 'constant frames per packet');
  assert.equal(caf.readUInt32BE(44), 1, 'channels');
  const pakt = caf.indexOf('pakt');
  assert.equal(Number(caf.readBigUInt64BE(pakt + 12)), 3);
  assert.equal(Number(caf.readBigUInt64BE(pakt + 20)), 3 * 960 - 312);
  assert.equal(caf.readUInt32BE(pakt + 28), 312, 'pre-skip as priming');
  // 300 as a varint is 0x82 0x2c.
  assert.deepEqual([...caf.subarray(pakt + 36, pakt + 40)], [0x82, 0x2c, 20, 40]);
  const data = caf.indexOf('data');
  assert.equal(Number(caf.readBigUInt64BE(data + 4)), 4 + 360);
  assert.equal(caf.length, data + 12 + 4 + 360);
  assert.equal(oggOpusToCaf(Buffer.from('not ogg at all, nope')), null);
});

test('voice downloads are recognised by their first bytes, whatever they are named', () => {
  const { audioKind, headHex } = require('./helpers/load-typescript.cjs').loader({}, {})('app/apps/telegram/ogg-opus.ts');
  const bytes = text => Uint8Array.from(text, ch => ch.charCodeAt(0));
  assert.equal(audioKind(bytes('OggS\0\x02')), 'ogg');
  assert.equal(audioKind(bytes('\0\0\0\x20ftypM4A ')), 'm4a');
  assert.equal(audioKind(bytes('ID3\x04')), 'mp3');
  assert.equal(audioKind(Uint8Array.of(0xff, 0xfb, 0x90)), 'mp3');
  assert.equal(audioKind(bytes('RIFF....')), 'wav');
  assert.equal(audioKind(Uint8Array.of(1, 2, 3, 4)), null);
  assert.equal(headHex(Uint8Array.of(1, 0xab)), '01 ab');
});
