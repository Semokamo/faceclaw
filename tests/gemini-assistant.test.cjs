const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/openai';

function chat() {
  const requests = [];
  const errors = [];
  const { streamOpenAiCompatibleChat } = loader({ setTimeout, clearTimeout, JSON }, {
    './sse': { openSseRequest: (url, body, headers, listener) => {
      requests.push({ url, body: JSON.parse(body), headers, listener });
      return { cancel() {} };
    } },
  })('app/native/openai-chat.ts');
  const send = (options) => streamOpenAiCompatibleChat({
    model: 'gemini-flash-latest', apiKey: 'fixture-key', system: 's', messages: [{ role: 'user', content: 'hi' }],
    onTextDelta() {}, onDone() {}, onError: (message) => errors.push(message), ...options,
  });
  return { requests, errors, send };
}

test('Gemini gets only the fields it knows: no Ollama think, no Open WebUI features; thinking off is its lowest level', () => {
  const h = chat();
  h.send({ baseUrl: GEMINI, thinkingOff: true, memory: false, webSearch: true });
  const request = h.requests[0];
  assert.equal(request.url, `${GEMINI}/chat/completions`);
  assert.equal(request.headers.Authorization, 'Bearer fixture-key');
  assert.equal(request.body.reasoning_effort, 'low');
  assert.equal('think' in request.body, false);
  assert.equal('features' in request.body, false);
  // Your own server still gets both.
  h.send({ baseUrl: 'https://my.server/api', thinkingOff: true, memory: false });
  assert.equal(h.requests[1].body.reasoning_effort, 'none');
  assert.equal(h.requests[1].body.think, false);
  assert.deepEqual({ ...h.requests[1].body.features }, { memory: false });
});

test('Gemini\'s errors say Gemini, not OpenAI-compatible', () => {
  const h = chat();
  h.send({ baseUrl: GEMINI });
  h.requests[0].listener.onHttpError(503, '');
  assert.deepEqual(h.errors, ['Gemini: service unavailable, try again shortly']);
});

test('the Gemini choice resolves to Google\'s API with its key and model, and needs a key', () => {
  const { resolveAssistantModel, GEMINI_DEFAULT_MODEL } = loader({}, {
    '../native/local-llm': { isLocalModelReady: () => false, isLocalModelSupported: () => true, LOCAL_MODEL: { id: 'apple', label: 'Apple Intelligence' } },
  })('app/assistant/models.ts');
  const keys = { anthropic: '', openai: '' };
  assert.equal(resolveAssistantModel('gemini', keys), null);
  const resolved = resolveAssistantModel('gemini', { ...keys, gemini: ' AIzaKey ' });
  assert.deepEqual({ ...resolved }, { selection: 'gemini', provider: 'openai-compatible', model: GEMINI_DEFAULT_MODEL, apiKey: 'AIzaKey', baseUrl: GEMINI });
  assert.equal(resolveAssistantModel('gemini', { ...keys, gemini: 'k', geminiModel: 'gemini-pro-latest' }).model, 'gemini-pro-latest');
});
