const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');

const { relevantTools } = loader({}, {})('app/assistant/tool-relevance.ts');
const specs = ['alarm.set', 'timer.set', 'notes.add', 'telegram.send_message', 'glasses.set_brightness', 'media.play_pause', 'app.fuse.new_game']
  .map(name => ({ name }));
const names = list => Array.from(list, spec => spec.name);

test('a small model is offered only the tools the request is about', () => {
  assert.deepEqual(names(relevantTools(specs, 'set a timer for 5 minutes', null, new Set())), ['timer.set', 'glasses.set_brightness']);
  assert.deepEqual(names(relevantTools(specs, 'به سارا پیام بده', null, new Set())), ['telegram.send_message', 'glasses.set_brightness']);
  // The open app's own tools, and tools already used in the conversation, stay on offer.
  assert.deepEqual(names(relevantTools(specs, 'and again', 'fuse', new Set(['notes.add']))),
    ['notes.add', 'glasses.set_brightness', 'app.fuse.new_game']);
});
