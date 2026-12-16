const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(file, modules) {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const context = { exports: {}, console, require: (name) => { if (!(name in modules)) throw new Error(`Unstubbed ${name}`); return modules[name]; } };
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText, context);
  return context.exports;
}

// A monospace stand-in font: 10px per character.
const font = (lineHeight) => ({ lineHeight, measureText: (text) => Array.from(text).length * 10 });
const large = font(24), small = font(12);
const wrapText = (f, text, width) => {
  const per = Math.max(1, Math.floor(width / 10));
  const lines = [];
  for (let i = 0; i < text.length; i += per) lines.push(text.slice(i, i + per));
  return lines.length ? lines : [''];
};
const { ChatView } = load('app/apps/telegram/chat-view.ts', {
  '../../graphics/image': { GrayImage: function GrayImage() { return fakeImage(); } },
  '../../graphics/rtl-text': { containsRtl: () => false, isRtlParagraph: () => false },
  '../../graphics/textwrap': { wrapText, truncateText: (_f, text) => text },
  '../../graphics/ui-fonts': { getDefaultLargeFont: () => large, getDefaultMediumFont: () => large, getDefaultSmallFont: () => small },
  '../../ui/clock-format': { formatClockTime: () => '12:00', formatClockDate: () => 'Mon 1 Jan' },
  '../../ui/metrics': { lineStep: (f) => f.lineHeight },
});

function fakeImage() {
  const rects = [];
  const texts = [];
  return {
    rects, texts,
    fillRoundedRect(x, y, w, h, value) { rects.push({ x, y, w, h, value, kind: 'fill' }); },
    drawRoundedRect(x, y, w, h, value) { rects.push({ x, y, w, h, value, kind: 'border' }); },
    drawLine() {},
    drawText(_f, x, y, text) { texts.push({ x, y, text }); },
    withDrawsBaked() { return this; },
    // A cut bubble: the source's texts inside the copied rows land shifted by the copy.
    bitBlt(source, x, y, { sy = 0, height = Infinity } = {}) {
      for (const t of source.texts) if (t.y >= sy && t.y < sy + height) texts.push({ x: t.x + x, y: t.y - sy + y, text: t.text });
      for (const r of source.rects) rects.push({ ...r, x: r.x + x, y: r.y - sy + y });
    },
  };
}

function client(count, { loadOlder = () => {} } = {}) {
  const messages = Array.from({ length: count }, (_, i) => ({
    id: i + 1, chatId: 1, sender: 'Sara', outgoing: i % 2 === 1, text: `message ${i + 1}`, date: 1, reactions: [],
  }));
  return {
    messages: () => messages,
    chat: () => ({ kind: 'group' }),
    messagesComplete: false,
    messagesLoading: false,
    loadOlderMessages: async () => loadOlder(),
  };
}

const area = { x: 0, y: 0, width: 400, height: 200 };
const selectedBubble = (image) => image.rects.find((r) => r.kind === 'border' && r.value === 255);

test('bubbles: mine on the right, theirs on the left, newest at the bottom and selected', () => {
  const view = new ChatView(client(3));
  const image = fakeImage();
  view.paint(image, area, true);
  const fills = image.rects.filter((r) => r.kind === 'fill');
  // Drawn bottom up: message 3 (theirs), 2 (mine), 1 (theirs).
  assert.equal(fills[0].x, 0);
  assert.ok(fills[1].x + fills[1].w === 400, 'mine hugs the right edge');
  assert.equal(view.selected().id, 3);
  assert.ok(selectedBubble(image).y > fills[1].y, 'the newest is selected');
});

test('scrolling moves the selection one message at a time and the view follows it', () => {
  let loads = 0;
  const view = new ChatView(client(30, { loadOlder: () => loads++ }));
  for (let i = 0; i < 20; i++) view.move(-1);
  assert.equal(view.selected().id, 10);
  const image = fakeImage();
  view.paint(image, area, true);
  const selected = selectedBubble(image);
  assert.ok(selected && selected.y >= 0 && selected.y + selected.h <= 200, 'the selected bubble is in view');
  for (let i = 0; i < 6; i++) view.move(-1);
  assert.ok(loads > 0, 'older messages load near the top');
  view.move(1);
  assert.equal(view.selected().id, 5);
});

test('a long message is shown whole, and scrolling pages through it before moving on', () => {
  const c = client(2);
  c.messages()[1].text = 'x '.repeat(2000);
  const view = new ChatView(c);
  assert.equal(view.selectedIsTruncated(400), false);
  const image = fakeImage();
  view.paint(image, area, true);
  assert.ok(image.texts.some((t) => t.text.startsWith('x')), 'its end shows at the bottom');
  view.move(-1);
  assert.equal(view.selected().id, c.messages()[1].id, 'scrolling up first pages through the long message');
});
