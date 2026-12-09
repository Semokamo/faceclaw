const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function load(file) {
  const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const context = { exports: {}, require: () => ({}), console };
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText, context, { filename: file });
  return context.exports;
}

const core = load('app/apps/stocks/stocks-core.ts');

test('symbols are upper-cased, deduplicated and cleaned', () => {
  assert.deepEqual([...core.parseStockSymbols(' aapl, msft;nvda  AAPL bad$ BRK.B ')], ['AAPL', 'MSFT', 'NVDA', 'BRK.B']);
  assert.deepEqual([...core.parseStockSymbols('')], []);
  assert.deepEqual([...core.parseStockSymbols(null)], []);
  assert.equal(core.normalizeStockSymbols('aapl msft'), 'AAPL, MSFT');
});

test('the symbol list is capped for the free rate limit', () => {
  const many = Array.from({ length: 30 }, (_, i) => `S${i}`).join(',');
  assert.equal(core.parseStockSymbols(many).length, core.MAX_STOCK_SYMBOLS);
});

test('Finnhub quotes parse; an unknown symbol (zeros) is null', () => {
  assert.deepEqual({ ...core.parseFinnhubQuote('AAPL', { c: 190.5, d: 1.2, dp: 0.634, pc: 189.3 }) },
    { symbol: 'AAPL', price: 190.5, changePercent: 0.634 });
  assert.equal(core.parseFinnhubQuote('XXXX', { c: 0, d: null, dp: null }), null);
  assert.equal(core.parseFinnhubQuote('X', null), null);
  assert.equal(core.parseFinnhubQuote('X', 'error'), null);
  assert.equal(core.parseFinnhubQuote('X', { c: 5 }).changePercent, 0);
});

test('prices and changes format compactly', () => {
  assert.equal(core.formatStockPrice(190.5), '190.50');
  assert.equal(core.formatStockPrice(65432.1), '65432');
  assert.equal(core.formatStockChange(0.634), '+0.63%');
  assert.equal(core.formatStockChange(-1.5), '-1.50%');
  assert.equal(core.formatStockChange(0), '0.00%');
  assert.equal(core.formatStockChange(-0.001), '0.00%');
});
