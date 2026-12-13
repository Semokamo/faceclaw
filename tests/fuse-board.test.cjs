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

const { FuseBoard, fuseLine } = load('app/apps/fuse/fuse-board.ts', {});

test('a line packs toward its start and fuses each equal pair once', () => {
  assert.equal(fuseLine([1, 1, 1, 1]).after.join(), '2,2,0,0');
  assert.equal(fuseLine([0, 2, 0, 2]).after.join(), '3,0,0,0');
  assert.equal(fuseLine([2, 1, 1, 0]).after.join(), '2,2,0,0');
  assert.equal(fuseLine([1, 1, 1, 1]).gained, 8); // two 4s
});

test('a slide that moves nothing adds no tile; a stuck board is over', () => {
  const board = new FuseBoard(() => 0);
  board.cells = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  assert.equal(board.slide('left'), false);
  assert.equal(board.cells.filter(Boolean).length, 1);
  assert.equal(board.slide('right'), true);
  assert.equal(board.cells[3], 1);
  assert.equal(board.cells.filter(Boolean).length, 2);
  board.cells = [1, 2, 1, 2, 2, 1, 2, 1, 1, 2, 1, 2, 2, 1, 2, 1];
  assert.equal(board.isOver(), true);
});
