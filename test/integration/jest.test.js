import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyFixture, hasNodeModules, whoflaked, byId } from '../helpers/fixture.js';

const skip = hasNodeModules('jest-app', 'jest') && hasNodeModules('jest-config-app', 'jest') ? false : 'run `npm install` in test/fixtures/jest-app first';

test('[OZ-004] jest: detect finds in-file and cross-file polluters', { skip }, () => {
  const dir = copyFixture('jest-app');
  const r = whoflaked(dir, ['--seed', '42', '--json', '-q']);
  assert.equal(r.code, 1, r.stderr);
  const t = byId(r.json);
  const s = '__tests__/state.test.js > ';
  assert.equal(t.get('__tests__/db-read.test.js > db file is absent on a clean checkout').category, 'victim');
  assert.deepEqual(t.get('__tests__/db-read.test.js > db file is absent on a clean checkout').investigation.culprits, ['__tests__/db-write.test.js > seeds the shared db file']);
  assert.deepEqual(t.get(s + 'cache > reports size zero on boot').investigation.culprits, [s + 'cache > stores an item']);
  assert.equal(t.get(s + 'settings > formats with the active locale').category, 'brittle');
  assert.equal(t.get('__tests__/math.test.js > talks to a slow service').category, 'nondeterministic');
  assert.equal(t.get('__tests__/math.test.js > divides numbers (bug)').category, 'broken');
  assert.match(t.get('__tests__/math.test.js > divides numbers (bug)').error, /expected 3, received 3\.5/);
});

test('[OZ-004] jest: --fail-on none exits 0 even with findings', { skip }, () => {
  const dir = copyFixture('jest-app');
  const r = whoflaked(dir, ['--seed', '42', '--repeat', '2', '--shuffles', '1', '--no-investigate', '--fail-on', 'none', '--no-save', '-q']);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(!fs.existsSync(path.join(dir, '.whoflaked')));
});

test('[OZ-004] jest: missing install gives a clear error and exit 2', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-nojest-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ devDependencies: { jest: '^30' } }));
  const r = whoflaked(dir, []);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /Jest is not installed/);
});

test('[OZ-008] jest: options after -- (--config in a sub-folder) survive targeted runs', { skip }, () => {
  const dir = copyFixture('jest-config-app');
  const r = whoflaked(dir, ['--runner', 'jest', '--seed', '7', '--json', '-q', '--', '--config', 'config/jest.config.js']);
  const t = byId(r.json);
  const f = '__tests__/cfg.test.js > ';
  assert.equal(t.get(f + 'cache is empty on boot').category, 'victim', r.stdout);
  assert.deepEqual(t.get(f + 'cache is empty on boot').investigation.culprits, [f + 'fills the cache']);
});

test('[OZ-007] jest: --html <file> is relative to --cwd, and .whoflaked gets a * .gitignore even with --no-save', { skip }, () => {
  const dir = copyFixture('jest-app');
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-elsewhere-'));
  const fast = ['--seed', '3', '--repeat', '1', '--shuffles', '0', '--no-investigate', '--fail-on', 'none', '-q'];
  const a = whoflaked(elsewhere, ['--cwd', dir, '--html', 'out/r.html', ...fast]);
  assert.equal(a.code, 0, a.stderr);
  assert.ok(fs.existsSync(path.join(dir, 'out', 'r.html')));
  assert.ok(!fs.existsSync(path.join(elsewhere, 'out')));
  const b = whoflaked(elsewhere, ['--cwd', dir, '--html', '--no-save', ...fast]);
  assert.equal(b.code, 0, b.stderr);
  assert.ok(fs.existsSync(path.join(dir, '.whoflaked', 'report.html')));
  assert.equal(fs.readFileSync(path.join(dir, '.whoflaked', '.gitignore'), 'utf8').trim(), '*');
});

const leakOf = (j, id) => byId(j).get(id).investigation.leak;

test('[OZ-009] jest: db-write creates .db, state.test changes src.cache and src.settings.locale (measured inside Jest\'s sandbox)', { skip }, () => {
  const dir = copyFixture('jest-app');
  const r = whoflaked(dir, ['--seed', '42', '--json', '-q']);
  const db = leakOf(r.json, '__tests__/db-read.test.js > db file is absent on a clean checkout');
  assert.equal(db.status, 'measured');
  assert.equal(db.mechanism, 'jest-setup');
  assert.deepEqual(db.changes, [{ kind: 'file', change: 'created', name: '.db', test: '__tests__/db-write.test.js > seeds the shared db file' }]);
  const s = '__tests__/state.test.js > ';
  const cache = leakOf(r.json, s + 'cache > reports size zero on boot');
  assert.deepEqual(cache.changes, [{ kind: 'var', name: 'src.cache', before: '[]', after: "['item']", test: s + 'cache > stores an item' }]);
  const locale = leakOf(r.json, s + 'settings > formats with the active locale');
  assert.equal(locale.changes[0].name, 'src.settings.locale');
  assert.deepEqual([locale.changes[0].before, locale.changes[0].after], ["'en'", "'tr'"]);
  assert.ok(db.suggestion.code.includes('fs.rmSync(".db", { force: true });'));
  assert.ok(cache.suggestion.code.includes('src.cache.length = 0;'));
  const out = whoflaked(dir, ['--seed', '42', '-v', '-q']);
  assert.match(out.stdout, /created file: \.db/);
  assert.match(out.stdout, /changed: src\.cache {2}\[\] → \['item'\]/);
  assert.match(out.stdout, /afterEach\(\(\) => \{/);
});

test('[OZ-009] jest: --no-fingerprint makes no extra run; the user\'s own setupFilesAfterEnv keeps running during the fingerprint run', { skip }, () => {
  const dir = copyFixture('jest-app');
  const off = whoflaked(dir, ['--seed', '42', '--no-fingerprint', '--json', '-q']);
  assert.ok(off.json.runs.every((x) => !x.kind.startsWith('leak fingerprint')));
  // Project with its own setup file that records that it ran: it must still run.
  fs.rmSync(path.join(dir, '__tests__'), { recursive: true });
  fs.mkdirSync(path.join(dir, '__tests__'));
  fs.writeFileSync(path.join(dir, 'own-setup.js'), "global.__ownSetupRan = true;\nrequire('node:fs').appendFileSync(process.env.OWN_SETUP_LOG || require('node:os').tmpdir() + '/own-setup.log', 'ran\\n');\n");
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', jest: { setupFilesAfterEnv: ['<rootDir>/own-setup.js'] } }));
  fs.writeFileSync(path.join(dir, '__tests__', 'a.test.js'), "const s = require('../src.js');\ntest('fills', () => { s.cache.push('x'); expect(global.__ownSetupRan).toBe(true); });\ntest('is empty', () => { expect(s.cache).toHaveLength(0); expect(global.__ownSetupRan).toBe(true); });\n");
  const r = whoflaked(dir, ['--seed', '4', '--json', '-q']);
  const leak = leakOf(r.json, '__tests__/a.test.js > is empty');
  assert.equal(leak.mechanism, 'jest-setup');
  assert.equal(leak.changes[0].name, 'src.cache');
  assert.equal(byId(r.json).get('__tests__/a.test.js > fills').category, 'stable', 'the project\'s own setup file was replaced');
});

test('[OZ-009] jest: environment and working directory are seen in the sandbox (names only); without a readable config the reporter still sees files', { skip }, () => {
  const dir = copyFixture('jest-app');
  fs.rmSync(path.join(dir, '__tests__'), { recursive: true });
  fs.mkdirSync(path.join(dir, '__tests__'));
  // Jest gives every test file its own copy of process.env, so the env check lives in the SAME file.
  fs.writeFileSync(path.join(dir, '__tests__', 'a-leak.test.js'), "test('leaks env and cwd and a file', () => {\n  process.env.WF_REGION = 'secret-eu';\n  process.chdir(__dirname);\n  require('node:fs').writeFileSync(require('node:path').join(__dirname, '..', 'leftover.txt'), 'x');\n});\ntest('env is clean', () => { expect(process.env.WF_REGION).toBeUndefined(); });\n");
  const r = whoflaked(dir, ['--seed', '4', '--json', '-q']);
  const leak = leakOf(r.json, '__tests__/a-leak.test.js > env is clean');
  assert.equal(leak.status, 'measured', JSON.stringify(r.json.tests.map((t) => [t.id, t.category])));
  assert.deepEqual(leak.changes.filter((c) => c.kind === 'env'), [{ kind: 'env', name: 'WF_REGION', change: 'set', test: '__tests__/a-leak.test.js > leaks env and cwd and a file' }]);
  assert.ok(leak.changes.some((c) => c.kind === 'cwd' && c.after.endsWith('__tests__')));
  assert.ok(leak.changes.some((c) => c.kind === 'file' && c.name === 'leftover.txt'));
  assert.ok(!JSON.stringify(leak).includes('secret-eu'));
  // Same project, but the setup file cannot be added: files and cwd only, and the report says so.
  fs.rmSync(path.join(dir, 'leftover.txt'), { force: true });
  process.env.WHOFLAKED_FP_NO_SETUP = '1';
  let fb;
  try { fb = whoflaked(dir, ['--seed', '4', '--json', '-q']); } finally { delete process.env.WHOFLAKED_FP_NO_SETUP; }
  const fl = leakOf(fb.json, '__tests__/a-leak.test.js > env is clean');
  assert.equal(fl.mechanism, 'jest-reporter');
  assert.ok(fl.changes.some((c) => c.kind === 'file' && c.name === 'leftover.txt'));
  assert.ok(!fl.changes.some((c) => c.kind === 'env'));
  assert.match(fl.note, /files and working directory only/);
});
