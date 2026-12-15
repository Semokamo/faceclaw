const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

// Compiled here: its type import (the map provider) does not build under the tests' config.
function loadFollower() {
  const file = path.join(__dirname, "../app/apps/navigate/route-follower.ts");
  const js = ts.transpileModule(fs.readFileSync(file, "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const module = { exports: {} };
  new Function("module", "exports", "require", js)(module, module.exports, require);
  return module.exports;
}
const { RouteFollower } = loadFollower();
const timing = require("../.test-build/app/g2/gesture-timing.js");

// About 111 m per 0.001 degree of latitude: walk 0.001, ride 0.002, walk 0.001 north.
function step(maneuverType, meters, lat) {
  return { distanceMeters: meters, durationSec: 0, name: maneuverType === "transit" ? "42" : "", instruction: "", maneuverType,
    maneuverModifier: "straight", exit: null, location: [0, lat] };
}
const route = {
  distanceMeters: 445, durationSec: 0,
  coordinates: [[0, 0], [0, 0.001], [0, 0.002], [0, 0.003], [0, 0.004]],
  steps: [step("depart", 111.2, 0), step("transit", 222.4, 0.001), step("continue", 111.2, 0.003), step("arrive", 0, 0.004)],
};

test("the route ahead splits into walking and riding pieces", () => {
  const follower = new RouteFollower(route);
  const pieces = follower.piecesAhead(0, 10000, (s) => s.maneuverType === "transit");
  assert.deepEqual(pieces.map((p) => p.ride), [false, true, false]);
  assert.ok(Math.abs(pieces[1].points[0][1] - 0.001) < 1e-5);
  assert.ok(Math.abs(pieces[1].points.at(-1)[1] - 0.003) < 1e-5);
});

test("a piece starts where the wearer is", () => {
  const follower = new RouteFollower(route);
  const pieces = follower.piecesAhead(150, 10000, (s) => s.maneuverType === "transit");
  assert.deepEqual(pieces.map((p) => p.ride), [true, false]);
  assert.ok(pieces[0].points[0][1] > 0.001);
});

test("gesture timing records each stage and its frame", () => {
  timing.clearGestureTimings();
  const t = timing.gestureReceived("index tap", 1000);
  timing.gestureStage(t, "dispatched", 1400);
  timing.gestureStage(t, "handled", 1410);
  const answered = timing.gestureFrameDrawn(1450);
  timing.gestureFrameSent(answered, 1500);
  assert.deepEqual(t.stages, { dispatched: 400, handled: 410, drawn: 450, sent: 500 });
  // A later frame does not count twice.
  assert.equal(timing.gestureFrameDrawn(1600).length, 0);
  assert.match(timing.gestureTimingReport(2000), /index tap/);
  timing.clearGestureTimings();
});
