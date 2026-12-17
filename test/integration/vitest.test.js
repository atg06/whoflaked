import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { copyFixture, hasNodeModules, whoflaked, byId } from '../helpers/fixture.js';

const skip = hasNodeModules('vitest-app', 'vitest') && hasNodeModules('vitest-config-app', 'vitest') ? false : 'run `npm install` in test/fixtures/vitest-app first';

test('[OZ-004] vitest: detect classifies every case and names each culprit', { skip }, () => {
  const dir = copyFixture('vitest-app');
  const r = whoflaked(dir, ['--seed', '42', '--json', '--html', '-q']);
  assert.equal(r.code, 1, r.stderr);
  const t = byId(r.json);
  const f = 'test/state.test.js > ';
  assert.equal(t.get(f + 'cache > cache starts empty').category, 'victim');
  assert.deepEqual(t.get(f + 'cache > cache starts empty').investigation.culprits, [f + 'cache > stores an item']);
  assert.equal(t.get(f + 'cache > reports size zero on boot').category, 'victim');
  assert.deepEqual(t.get(f + 'cache > reports size zero on boot').investigation.culprits, [f + 'cache > stores an item']);
  assert.equal(t.get(f + 'settings > formats with the active locale').category, 'brittle');
  assert.deepEqual(t.get(f + 'settings > formats with the active locale').investigation.culprits, [f + 'settings > switches locale to tr']);
  assert.equal(t.get('test/math.test.js > talks to a slow service').category, 'nondeterministic');
  assert.equal(t.get('test/math.test.js > divides numbers (bug)').category, 'broken');
  assert.equal(t.get('test/math.test.js > adds numbers').category, 'stable');
  for (const id of [f + 'cache > cache starts empty', f + 'settings > formats with the active locale']) {
    assert.equal(t.get(id).investigation.confirmed, true, id);
  }
  assert.ok(fs.existsSync(path.join(dir, '.whoflaked', 'report.md')));
  assert.ok(fs.existsSync(path.join(dir, '.whoflaked', 'report.html')));
  assert.equal(fs.readFileSync(path.join(dir, '.whoflaked', '.gitignore'), 'utf8'), '*\n');
});

test('[OZ-004] vitest: bisect explains a single test', { skip }, () => {
  const dir = copyFixture('vitest-app');
  const r = whoflaked(dir, ['bisect', 'reports size zero on boot', '--seed', '3', '-q']);
  assert.equal(r.code, 1, r.stderr);
  assert.match(r.stdout, /ORDER-DEPENDENT/);
  assert.match(r.stdout, /fails after: test\/state\.test\.js > cache > stores an item {2}✓ confirmed/);
});

test('[OZ-004] vitest: a broken test file is reported, not hidden', { skip }, () => {
  const dir = copyFixture('vitest-app');
  fs.writeFileSync(path.join(dir, 'test', 'syntax.test.js'), 'import { test } from "vitest";\ntest("x", () => { ;;; }\n');
  const r = whoflaked(dir, ['--seed', '1', '--repeat', '1', '--shuffles', '1', '--no-investigate', '--json', '-q']);
  assert.ok(r.json, r.stderr);
  assert.ok(r.json.fileErrors.some((e) => e.file.endsWith('syntax.test.js')), JSON.stringify(r.json.fileErrors));
});

test('[OZ-008] vitest: --config after -- survives targeted runs (single-test selection works)', { skip }, () => {
  const dir = copyFixture('vitest-config-app');
  const r = whoflaked(dir, ['--runner', 'vitest', '--seed', '7', '--json', '-q', '--', '--config', 'config/vitest.config.mjs']);
  const t = byId(r.json);
  const f = 'checks/state.check.js > ';
  assert.equal(t.get(f + 'cache is empty on boot').category, 'victim', r.stdout);
  assert.deepEqual(t.get(f + 'cache is empty on boot').investigation.culprits, [f + 'fills the cache']);
});

test('[OZ-009] vitest: fingerprint is outside-in (files only); in-memory culprits give an honest "empty" with the reason, a file writer is named', { skip }, () => {
  const dir = copyFixture('vitest-app');
  const r = whoflaked(dir, ['--seed', '42', '--json', '-q']);
  const leak = byId(r.json).get('test/state.test.js > cache > reports size zero on boot').investigation.leak;
  assert.equal(leak.mechanism, 'external-fs');
  assert.equal(leak.status, 'empty');
  assert.deepEqual(leak.covers, ['files']);
  assert.match(leak.note, /worker processes/);
  // A culprit that leaves a file behind.
  fs.rmSync(path.join(dir, 'test'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'test'));
  fs.writeFileSync(path.join(dir, 'test', 'db.test.js'), [
    "import { test, expect } from 'vitest';",
    "import fs from 'node:fs';",
    "test('seeds the shared db file', () => { fs.writeFileSync('.db', 'dirty'); });",
    "test('db file is absent', () => { expect(fs.existsSync('.db')).toBe(false); });",
    '',
  ].join('\n'));
  // Like many real suites: reset the "database" once before every run.
  fs.writeFileSync(path.join(dir, 'gs.js'), "import fs from 'node:fs';\nexport default () => fs.rmSync('.db', { force: true });\n");
  fs.writeFileSync(path.join(dir, 'vitest.config.mjs'), "export default { test: { globalSetup: ['./gs.js'] } };\n");
  const r2 = whoflaked(dir, ['--seed', '5', '--json', '-q']);
  const t = byId(r2.json).get('test/db.test.js > db file is absent');
  assert.equal(t.category, 'victim', JSON.stringify(r2.json.tests.map((x) => [x.id, x.category])));
  // Seen from outside: the file existed after the previous run, the global setup removed it and the
  // culprit wrote it again, so "created" and "modified" are both right; what matters is the name.
  const [change] = t.investigation.leak.changes;
  assert.equal(t.investigation.leak.changes.length, 1);
  assert.deepEqual([change.kind, change.name], ['file', '.db']);
  assert.ok(['created', 'modified'].includes(change.change));
  assert.ok(t.investigation.leak.suggestion.code.includes("import { afterEach } from 'vitest';"));
  assert.ok(t.investigation.leak.suggestion.code.includes('.db'));
  const out = whoflaked(dir, ['--seed', '5', '-q']);
  assert.match(out.stdout, /(created|modified) file: \.db/);
});
