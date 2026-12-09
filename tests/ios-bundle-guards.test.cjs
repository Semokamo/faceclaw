// Guards for two ways the iOS app failed at runtime while every compile step passed:
//  - a page opened by moduleName that onboarding-register.ios.ts doesn't register
//    (iOS bundles only registered pages: "Failed to load component from module");
//  - a regex using Unicode property escapes (\p{...}), which the iOS runtime's V8
//    can't parse, so the whole bundle fails to load (app/util/unicode-class.ts).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const app = path.join(root, 'app');

function sources(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sources(full, out);
    else if (/\.(ts|js|mjs)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

/** Drop comments so documentation that quotes a pattern doesn't count. */
function code(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

test('every page the iOS code opens by moduleName is registered for the iOS bundle', () => {
  const register = fs.readFileSync(path.join(app, 'phone-ui/onboarding-register.ios.ts'), 'utf8');
  const registered = new Set([...register.matchAll(/registerModule\('([^']+)'/g)].map(m => m[1]));
  const missing = [];
  for (const file of sources(app).filter(f => /\.ios\.ts$/.test(f))) {
    for (const m of code(fs.readFileSync(file, 'utf8')).matchAll(/moduleName:\s*['"]([^'"]+)['"]/g)) {
      if (!registered.has(m[1])) missing.push(`${path.relative(root, file)}: ${m[1]}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('no regex uses Unicode property escapes, which the iOS runtime cannot parse', () => {
  const offenders = [];
  for (const file of sources(app)) {
    const text = code(fs.readFileSync(file, 'utf8'));
    if (/\\[pP]\{/.test(text)) offenders.push(path.relative(root, file));
  }
  assert.deepEqual(offenders, []);
});
