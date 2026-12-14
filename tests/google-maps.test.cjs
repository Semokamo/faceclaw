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

const g = load('app/native/google-maps-core.ts');
const fixture = (mode) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', `google-route-${mode}.json`), 'utf8'));

test('polyline decoding matches Google\'s documented example', () => {
  const points = g.decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
  assert.deepEqual(Array.from(points, (p) => [...p]), [[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]]);
  assert.equal(g.decodePolyline('').length, 0);
});

test('a real public transport route: walk, subway with line and stops, walk, arrive', () => {
  const route = g.parseGoogleRoute(fixture('transit'));
  assert.equal(route.distanceMeters, 4067);
  assert.equal(route.durationSec, 929);
  assert.ok(route.coordinates.length > 10);
  const transit = route.steps.find((step) => step.maneuverType === 'transit');
  assert.ok(transit, 'has a transit step');
  assert.match(transit.instruction, /^Take U2 toward U Ruhleben \(Berlin\) from .+ at 12:20 PM, 7 stops, get off at Potsdamer Platz$/);
  assert.equal(transit.name, 'U2');
  assert.ok(!route.steps.some((step) => !step.instruction), 'empty steps are dropped');
  assert.ok(!route.steps.some((step) => step.instruction.includes('\n')), 'only the first instruction line');
  const last = route.steps.at(-1);
  assert.equal(last.maneuverType, 'arrive');
  assert.deepEqual([...last.location], [...route.coordinates.at(-1)]);
});

test('a real driving route maps Google maneuvers to turn glyphs', () => {
  const route = g.parseGoogleRoute(fixture('drive'));
  assert.equal(route.steps[0].maneuverType, 'depart');
  assert.equal(route.steps[1].maneuverModifier, 'right');
  assert.ok(route.steps.some((step) => step.maneuverModifier === 'uturn'));
  for (const step of route.steps) {
    assert.ok(Number.isFinite(step.location[0]) && Number.isFinite(step.location[1]));
    assert.ok(step.durationSec >= 0);
  }
});

test('maneuver names map onto the glyph set', () => {
  assert.deepEqual({ ...g.maneuverFor('TURN_SLIGHT_LEFT') }, { type: 'turn', modifier: 'slight left' });
  assert.deepEqual({ ...g.maneuverFor('TURN_SHARP_RIGHT') }, { type: 'turn', modifier: 'sharp right' });
  assert.deepEqual({ ...g.maneuverFor('ROUNDABOUT_LEFT') }, { type: 'roundabout', modifier: 'left' });
  assert.deepEqual({ ...g.maneuverFor('RAMP_RIGHT') }, { type: 'turn', modifier: 'slight right' });
  assert.deepEqual({ ...g.maneuverFor('MERGE') }, { type: 'continue', modifier: 'straight' });
  assert.deepEqual({ ...g.maneuverFor('') }, { type: 'continue', modifier: 'straight' });
});

test('no route and empty bodies throw readable errors', () => {
  assert.throws(() => g.parseGoogleRoute({}), /no route/);
  assert.throws(() => g.parseGoogleRoute(null), /no route/);
});

test('travel modes and request bodies', () => {
  const body = g.routesRequestBody({ latitude: 1, longitude: 2 }, { latitude: 3, longitude: 4 }, 'transit');
  assert.equal(body.travelMode, 'TRANSIT');
  assert.equal(body.origin.location.latLng.longitude, 2);
  assert.equal(g.routesRequestBody({ latitude: 1, longitude: 2 }, { latitude: 3, longitude: 4 }, 'cycling').travelMode, 'BICYCLE');
  assert.equal(g.placesRequestBody('cafe', null, 5).locationBias, undefined);
  assert.equal(g.placesRequestBody('cafe', { latitude: 1, longitude: 2 }, 5).locationBias.circle.radius, g.PLACES_BIAS_RADIUS_M);
});

test('places parse with distance from the user', () => {
  const places = g.parsePlaces ?? g.parseGooglePlaces;
  const result = places({ places: [
    { displayName: { text: 'Potsdamer Platz' }, formattedAddress: 'Berlin', location: { latitude: 52.5092, longitude: 13.3761 } },
    { displayName: { text: 'Broken' } },
  ] }, { latitude: 52.5219, longitude: 13.4132 });
  assert.equal(result.length, 1);
  assert.equal(result[0].name, 'Potsdamer Platz');
  assert.ok(result[0].distanceMeters > 2500 && result[0].distanceMeters < 3000, String(result[0].distanceMeters));
});

test('every Google route parses, with a line naming its transit lines or its way', () => {
  const transit = g.parseGoogleRoutes(fixture('transit'));
  assert.ok(transit.length >= 1);
  assert.match(transit[0].summary, /\S/);
  const drive = fixture('drive');
  const two = g.parseGoogleRoutes({ routes: [{ ...drive.routes[0], description: 'A9' }, { ...drive.routes[0], description: 'B2' }] });
  assert.equal(two.map((route) => route.summary).join('|'), 'via A9|via B2');
  assert.equal(g.routesRequestBody({ latitude: 1, longitude: 2 }, { latitude: 3, longitude: 4 }, 'transit').computeAlternativeRoutes, true);
});
