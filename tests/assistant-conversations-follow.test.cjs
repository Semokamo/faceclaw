const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');

class FakeSession {
  constructor(config) { this.config = config; this.active = false; }
  configure(config) { this.config = config; }
  onChanged() {}
  isTurnActive() { return this.active; }
  history() { return { messages: [], transcript: [] }; }
}

function fixture({ setting, saved = '', unavailable = [] }) {
  const state = { setting };
  const { AssistantConversations } = loader({ JSON, Date, Math }, {
    './session': { AssistantSession: FakeSession },
    './models': {
      ASSISTANT_MODEL_VALUES: ['auto', 'qwen', 'openai-compatible'],
      supportedAssistantModel: (model) => model,
    },
  })('app/assistant/conversations.ts');
  const conversations = new AssistantConversations(
    (model) => (unavailable.includes(model) ? null : { model }),
    () => state.setting,
    () => {},
    saved,
  );
  return { conversations, state };
}

const savedOn = (model) => JSON.stringify({ selectedId: 'a', conversations: [{ id: 'a', model, reasoning: 'default', history: { messages: [{ role: 'user' }], transcript: [] } }] });

test('a chat started on the AI server moves to the on-phone model when the setting does, keeping its history', () => {
  const { conversations, state } = fixture({ setting: 'openai-compatible', saved: savedOn('openai-compatible') });
  state.setting = 'qwen';
  assert.equal(conversations.followDefault(), true);
  assert.equal(conversations.current().model, 'qwen');
  assert.equal(conversations.current().session.config.model, 'qwen');
  assert.equal(conversations.current().history.messages.length, 1);
});

test('it stays put while a reply is coming, or when the new model can\'t run', () => {
  const busy = fixture({ setting: 'openai-compatible', saved: savedOn('openai-compatible') });
  busy.conversations.ensureSession().active = true;
  busy.state.setting = 'qwen';
  assert.equal(busy.conversations.followDefault(), false);
  assert.equal(busy.conversations.current().model, 'openai-compatible');
  const off = fixture({ setting: 'qwen', saved: savedOn('openai-compatible'), unavailable: ['qwen'] });
  assert.equal(off.conversations.followDefault(), false);
  assert.equal(off.conversations.current().model, 'openai-compatible');
});
