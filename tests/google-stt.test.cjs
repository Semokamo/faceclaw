const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');

const load = loader({}, { './cloud-stt': { encodeBase64: () => 'QUJD', CLOUD_STT_SAMPLE_RATE: 16000 } });
const { recognizeBody, parseRecognize, GoogleSttClient } = load('app/native/google-stt.ts');
const plain = value => JSON.parse(JSON.stringify(value));

test('Google is asked for English and Farsi unless a language is set', () => {
  assert.deepEqual(plain(recognizeBody('QUJD', '')).config,
    { encoding: 'LINEAR16', sampleRateHertz: 16000, languageCode: 'en-US', alternativeLanguageCodes: ['fa-IR'], enableAutomaticPunctuation: true });
  assert.equal(recognizeBody('QUJD', 'fa').config.languageCode, 'fa-IR');
  assert.equal(recognizeBody('QUJD', 'fa').config.alternativeLanguageCodes, undefined);
  assert.equal(parseRecognize('{"results":[{"alternatives":[{"transcript":"سلام"}]},{"alternatives":[{"transcript":" hello "}]}]}'), 'سلام hello');
  assert.equal(parseRecognize('{}'), '');
});

test('a piece of speech goes to Google with the key in a header and comes back final', async () => {
  const requests = [], transcripts = [];
  const http = async request => { requests.push(request); return { status: 200, text: '{"results":[{"alternatives":[{"transcript":"hi there"}]}]}' }; };
  const client = new GoogleSttClient({
    apiKey: 'k', onTranscript: event => transcripts.push(event), onStatus() {}, onError: message => { throw new Error(message); },
  }, '', http);
  client.start();
  const loud = new Uint8Array(32000);
  for (let i = 0; i < loud.length; i += 2) { loud[i] = 0x00; loud[i + 1] = i % 4 ? 0x10 : 0xf0; }
  client.acceptPcm(loud);
  client.finish();
  await new Promise(resolve => setTimeout(resolve, 10));
  const final = requests.at(-1);
  assert.equal(final.headers['X-Goog-Api-Key'], 'k');
  assert.match(final.url, /speech:recognize$/);
  assert.equal(transcripts.at(-1).isFinal, true);
  assert.equal(transcripts.at(-1).text, 'hi there');
});
