const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

// Compiled here, like route-follower: plain modules with no app imports.
const loaded = {};
function load(name) {
  if (loaded[name]) return loaded[name];
  const file = path.join(__dirname, `../app/apps/crates/${name}.ts`);
  const js = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const module = { exports: {} };
  loaded[name] = module.exports;
  new Function("module", "exports", "require", js)(module, module.exports, (id) => load(id.replace("./", "")));
  return module.exports;
}
const { parseLevel, move, undo, solved } = load("crates-game");
const { CRATES_LEVELS } = load("crates-levels");

test("pushing a crate onto its spot solves the level, and undo takes it back", () => {
  const state = parseLevel(["#####", "#@$.#", "#####"]);
  assert.equal(solved(state), false);
  assert.equal(move(state, "right"), true);
  assert.equal(state.pushes, 1);
  assert.equal(solved(state), true);
  assert.equal(move(state, "right"), false, "a crate against a wall doesn't move");
  assert.equal(undo(state), true);
  assert.equal(solved(state), false);
  assert.equal(state.moves, 0);
});

test("two crates in a row can't be pushed", () => {
  const state = parseLevel(["######", "#@$$.#", "######"]);
  assert.equal(move(state, "right"), false);
  assert.equal(state.moves, 0);
});

test("there are at least 100 levels, each with as many crates as spots and none solved yet", () => {
  assert.ok(CRATES_LEVELS.length >= 100, `${CRATES_LEVELS.length} levels`);
  for (const [index, map] of CRATES_LEVELS.entries()) {
    const state = parseLevel(map);
    const spots = state.goals.filter(Boolean).length;
    assert.equal(state.crates.size, spots, `level ${index + 1}`);
    assert.ok(state.crates.size >= 2, `level ${index + 1}`);
    assert.equal(solved(state), false, `level ${index + 1}`);
    for (const crate of state.crates) assert.ok(state.inside[crate], `level ${index + 1}: crate outside the walls`);
  }
});
