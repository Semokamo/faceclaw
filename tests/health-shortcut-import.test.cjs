const test = require('node:test');
const assert = require('node:assert/strict');
const { loader } = require('./helpers/load-typescript.cjs');

const load = loader({}, {});
const { parseShortcutHealth } = load('app/health/health-shortcut-import.ts');

test('shortcut lines become hourly samples and sleep stages; bad lines are counted', () => {
  const text = [
    'type,start,end,value',
    'Steps,2026-12-13T08:00:00Z,2026-12-13T08:10:00Z,500',
    'steps,2026-12-13T08:30:00Z,2026-12-13T08:40:00Z,"23 count"',
    'Heart Rate,2026-12-13T08:05:00Z,,72 count/min',
    'heart rate,2026-12-13T08:50:00Z,,80',
    'Blood Oxygen,2026-12-13T09:00:00Z,,0.97',
    'Sleep,2026-12-13T01:00:00Z,2026-12-13T02:30:00Z,Deep',
    'sleep,2026-12-13T03:00:00Z,2026-12-13T02:00:00Z,Core',
    'weight,2026-12-13T08:00:00Z,,80',
    'steps,not a date,,5',
  ].join('\n');
  const { samples, sleep, skipped } = parseShortcutHealth(text);
  const by = metric => samples.filter(sample => sample.metric === metric);
  assert.equal(by('steps').length, 1);
  assert.equal(by('steps')[0].total, 523);
  assert.equal(by('heartRate')[0].min, 72);
  assert.equal(by('heartRate')[0].max, 80);
  assert.equal(by('heartRate')[0].avg, 76);
  assert.equal(Math.round(by('spo2')[0].avg), 97);
  assert.deepEqual(JSON.parse(JSON.stringify(sleep)), [{ startMs: Date.parse('2026-12-13T01:00:00Z'), endMs: Date.parse('2026-12-13T02:30:00Z'), stage: 4 }]);
  assert.equal(skipped, 3);
});
