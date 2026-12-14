const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, modules = {}) {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const context = { exports: {}, require: (name) => modules[name] ?? {}, console };
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, context, { filename: file });
  return context.exports;
}

const core = load('app/apps/telegram/telegram-core.ts');
const nameMatch = load('app/apps/telegram/name-match.ts');
const { TelegramClient, chatKind } = load('app/apps/telegram/telegram-client.ts', { './telegram-core': core, './name-match': nameMatch, './telegram-settings': { telegramAnonymousSetting: { get: () => false } } });

test('a spoken name close to a chat name still matches it', () => {
  const { nameCloseness } = nameMatch;
  assert.ok(nameCloseness('Zoha', 'Zohreh') > 0);
  assert.ok(nameCloseness('zohre', 'Zohreh Ahmadi') > 0);
  assert.ok(nameCloseness('Zohreh', 'Zohreh') > nameCloseness('Zoha', 'Zohreh'));
  assert.equal(nameCloseness('Ali', 'Zohreh'), 0);
  assert.equal(nameCloseness('Zoha Karimi', 'Zohreh'), 0);
});

function fakeTd() {
  const sent = [];
  const queue = [];
  return {
    sent,
    push(message) { queue.push(JSON.stringify({ '@client_id': 7, ...message })); },
    reply(type, body = {}) {
      const request = sent.filter((r) => r['@type'] === type).at(-1);
      assert.ok(request, `${type} was sent`);
      this.push({ ...body, '@extra': request['@extra'] });
    },
    last(type) { return sent.filter((r) => r['@type'] === type).at(-1); },
    tdjson: {
      createClient: () => 7,
      send: (id, request) => { assert.equal(id, 7); sent.push(JSON.parse(request)); },
      receive: () => queue.shift() ?? null,
      execute: () => null,
    },
  };
}

function client(td, keys = { id: '22', hash: 'abc' }) {
  return new TelegramClient({
    tdjson: td ? td.tdjson : null,
    apiId: () => keys.id,
    apiHash: () => keys.hash,
    dataDirectory: () => '/docs/telegram',
    setInterval: () => 1,
    clearInterval: () => {},
    deviceModel: 'test',
    applicationVersion: '1',
  });
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('without TDLib the app says so; without keys it asks for them', () => {
  assert.equal(client(null).state, 'unsupported');
  const td = fakeTd();
  const c = client(td, { id: '', hash: '' });
  c.start();
  assert.equal(c.state, 'needs-keys');
  assert.equal(td.sent.length, 0);
});

test('sign in: parameters, phone, a wrong code, the right code, then the chat list', async () => {
  const td = fakeTd();
  const c = client(td);
  c.start();
  assert.equal(c.state, 'starting');
  td.push({ '@type': 'updateAuthorizationState', authorization_state: { '@type': 'authorizationStateWaitTdlibParameters' } });
  c.poll();
  const params = td.last('setTdlibParameters');
  assert.equal(params.api_id, 22);
  assert.equal(params.api_hash, 'abc');
  assert.equal(params.database_directory, '/docs/telegram/db');
  td.reply('setTdlibParameters', { '@type': 'ok' });
  td.push({ '@type': 'updateAuthorizationState', authorization_state: { '@type': 'authorizationStateWaitPhoneNumber' } });
  c.poll();
  assert.equal(c.state, 'needs-phone');

  c.submitPhoneNumber(' +1 (555) 010-0200 ');
  assert.equal(td.last('setAuthenticationPhoneNumber').phone_number, '+15550100200');
  td.reply('setAuthenticationPhoneNumber', { '@type': 'ok' });
  td.push({ '@type': 'updateAuthorizationState', authorization_state: { '@type': 'authorizationStateWaitCode' } });
  c.poll();
  assert.equal(c.state, 'needs-code');

  c.submitCode('12-345');
  assert.equal(td.last('checkAuthenticationCode').code, '12345');
  td.reply('checkAuthenticationCode', { '@type': 'error', code: 400, message: 'PHONE_CODE_INVALID' });
  c.poll();
  await flush();
  assert.equal(c.state, 'needs-code', 'a wrong code stays on the code step');
  assert.match(c.error, /PHONE_CODE_INVALID/);

  c.submitCode('54321');
  td.reply('checkAuthenticationCode', { '@type': 'ok' });
  td.push({ '@type': 'updateAuthorizationState', authorization_state: { '@type': 'authorizationStateReady' } });
  c.poll();
  assert.equal(c.state, 'ready');
  assert.equal(c.error, '');
  assert.ok(td.last('loadChats'));
});

function readyClient() {
  const td = fakeTd();
  const c = client(td);
  c.start();
  td.push({ '@type': 'updateAuthorizationState', authorization_state: { '@type': 'authorizationStateReady' } });
  td.push({ '@type': 'updateUser', user: { id: 5, first_name: 'Sara', last_name: 'K' } });
  td.push({ '@type': 'updateNewChat', chat: { id: 100, title: 'Sara K', unread_count: 2, positions: [], last_message: null } });
  td.push({ '@type': 'updateNewChat', chat: { id: -1001, title: 'خانواده', unread_count: 0, positions: [] } });
  td.push({ '@type': 'updateNewChat', chat: { id: 300, title: 'Archived only', positions: [] } });
  td.push({ '@type': 'updateChatPosition', chat_id: 100, position: { list: { '@type': 'chatListMain' }, order: '9223372036854775000' } });
  td.push({ '@type': 'updateChatPosition', chat_id: -1001, position: { list: { '@type': 'chatListMain' }, order: '9223372036854775807' } });
  td.push({ '@type': 'updateChatPosition', chat_id: 300, position: { list: { '@type': 'chatListArchive' }, order: '5' } });
  td.push({ '@type': 'updateChatLastMessage', chat_id: 100, positions: [], last_message: {
    id: 10, chat_id: 100, is_outgoing: false, date: 1, sender_id: { '@type': 'messageSenderUser', user_id: 5 },
    content: { '@type': 'messageVoiceNote', voice_note: { duration: 75 } } } });
  c.poll();
  return { td, c };
}

test('the main chat list is ordered by Telegram\'s 64-bit order and skips other lists', () => {
  const { c } = readyClient();
  const chats = Array.from(c.chatList());
  assert.deepEqual(chats.map((chat) => chat.id), [-1001, 100]);
  assert.equal(chats[1].lastText, '[Voice 1:15]');
  assert.equal(chats[1].lastSender, 'Sara K');
  assert.equal(chats[1].unread, 2);
});

test('opening a chat loads history oldest first, marks it read, and takes new messages', async () => {
  const { td, c } = readyClient();
  const opening = c.openChatById(100);
  assert.ok(td.last('openChat'));
  const msg = (id, text, outgoing = false) => ({ id, chat_id: 100, is_outgoing: outgoing, date: id,
    sender_id: { '@type': 'messageSenderUser', user_id: 5 }, content: { '@type': 'messageText', text: { text } } });
  td.reply('getChatHistory', { '@type': 'messages', messages: [msg(30, 'newest')] });
  c.poll(); await flush();
  assert.equal(td.last('getChatHistory').from_message_id, 30, 'pages back from the oldest seen');
  td.reply('getChatHistory', { '@type': 'messages', messages: [msg(20, 'سلام', true), msg(10, 'first')] });
  c.poll(); await flush();
  td.reply('getChatHistory', { '@type': 'messages', messages: [] });
  c.poll(); await opening;
  assert.deepEqual(Array.from(c.messages(), (m) => m.text), ['first', 'سلام', 'newest']);
  assert.equal(c.messages()[1].sender, 'Me');
  assert.equal(c.messages()[0].sender, 'Sara K');
  assert.deepEqual([...td.last('viewMessages').message_ids], [10, 20, 30]);

  td.push({ '@type': 'updateNewMessage', message: msg(40, 'hi again') });
  td.push({ '@type': 'updateNewMessage', message: { ...msg(50, 'other chat'), chat_id: 999 } });
  c.poll();
  assert.equal(c.messages().at(-1).text, 'hi again');
  assert.equal(c.messages().length, 4);

  const sending = c.sendText('  on my way  ');
  const sent = td.last('sendMessage');
  assert.equal(sent.chat_id, 100);
  assert.equal(sent.input_message_content.text.text, 'on my way');
  td.reply('sendMessage', { '@type': 'message', id: 1 });
  c.poll(); await sending;

  c.closeOpenChat();
  assert.ok(td.last('closeChat'));
  assert.equal(c.messages().length, 0);
});

test('message content becomes short readable text', () => {
  assert.equal(core.messageContentText({ '@type': 'messagePhoto', caption: { text: 'beach' } }), '[Photo] beach');
  assert.equal(core.messageContentText({ '@type': 'messageSticker' }), '[Sticker]');
  assert.equal(core.messageContentText({ '@type': 'messageChatAddMembers' }), '[Chat add members]');
  assert.equal(core.messageContentText(null), '[Message]');
  assert.equal(core.formatDuration(5), '0:05');
  assert.ok(core.compareChatOrder('10', '9') < 0);
  assert.equal(core.compareChatOrder('5', '5'), 0);
});

test('chats sort into chats, groups (supergroups included) and channels', () => {
  assert.equal(chatKind({ '@type': 'chatTypePrivate' }), 'chat');
  assert.equal(chatKind({ '@type': 'chatTypeSecret' }), 'chat');
  assert.equal(chatKind({ '@type': 'chatTypeBasicGroup' }), 'group');
  assert.equal(chatKind({ '@type': 'chatTypeSupergroup', is_channel: false }), 'group');
  assert.equal(chatKind({ '@type': 'chatTypeSupergroup', is_channel: true }), 'channel');
});

test('chats load a page at a time, and a burst of updates repaints once', async () => {
  const { td, c } = readyClient();
  assert.equal(td.sent.filter((r) => r['@type'] === 'loadChats').length, 1);
  c.loadMoreChats();
  assert.equal(td.sent.filter((r) => r['@type'] === 'loadChats').length, 1, 'one page at a time');
  td.reply('loadChats', { '@type': 'ok' });
  c.poll(); await flush(); await flush();
  c.loadMoreChats();
  assert.equal(td.sent.filter((r) => r['@type'] === 'loadChats').length, 2, 'the next page once the first is in');
  td.reply('loadChats', { '@type': 'error', code: 404, message: 'Not Found' });
  c.poll(); await flush(); await flush();
  assert.equal(c.chatsComplete, true);
  c.loadMoreChats();
  assert.equal(td.sent.filter((r) => r['@type'] === 'loadChats').length, 2, 'nothing more once all are in');

  let repaints = 0;
  c.onChange(() => repaints++);
  for (let id = 1; id <= 50; id++) td.push({ '@type': 'updateNewChat', chat: { id, title: `c${id}`, positions: [] } });
  c.poll();
  assert.equal(repaints, 1);
});

test('older messages load a page at a time as the chat scrolls up', async () => {
  const { td, c } = readyClient();
  const msg = (id) => ({ id, chat_id: 100, is_outgoing: false, date: id,
    sender_id: { '@type': 'messageSenderUser', user_id: 5 }, content: { '@type': 'messageText', text: { text: `m${id}` } } });
  const page = (from) => Array.from({ length: 15 }, (_, i) => msg(from - i));
  const opening = c.openChatById(100);
  td.reply('getChatHistory', { '@type': 'messages', messages: page(100) });
  c.poll(); await opening;
  assert.equal(c.messages().length, 15);
  assert.equal(td.sent.filter((r) => r['@type'] === 'getChatHistory').length, 1, 'a full page needs one request');

  const older = c.loadOlderMessages();
  assert.equal(td.last('getChatHistory').from_message_id, 86);
  td.reply('getChatHistory', { '@type': 'messages', messages: page(85) });
  c.poll(); await older;
  assert.equal(c.messages().length, 30);
  assert.equal(c.messages()[0].text, 'm71');

  const end = c.loadOlderMessages();
  td.reply('getChatHistory', { '@type': 'messages', messages: [] });
  c.poll(); await end;
  assert.equal(c.messagesComplete, true);
});
