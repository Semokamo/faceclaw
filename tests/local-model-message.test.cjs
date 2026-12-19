const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');

const { localModelUserMessage } = loader({}, {})('app/prompts.ts');
const ctx = { localTime: 'Friday 10:00', screenOn: true, foregroundApp: 'home', foregroundTitle: 'Hub', headsetBattery: 80, weather: null };

test('the on-phone model gets the request last, and the glasses state only when asked about it', () => {
  const joke = localModelUserMessage('tell me a joke', ctx);
  assert.ok(joke.endsWith('\n\ntell me a joke'));
  assert.ok(!/battery|display/i.test(joke.split('\n\n')[0]));
  const battery = localModelUserMessage("what's my glasses battery", ctx);
  assert.match(battery, /Glasses battery: 80%/);
});
