import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { detect } from '../../src/core/detect.js';
import { bisect } from '../../src/core/bisect.js';
import { sanitizeChanges, describeChange, leakLines, attachLeak, measureLeak } from '../../src/core/fingerprint.js';
import { jest } from '../../src/runners/jest.js';
import { pytest } from '../../src/runners/pytest.js';
import { vitest } from '../../src/runners/vitest.js';
import { parseArgs } from '../../src/cli.js';
import { fakeSession } from '../helpers/fake.js';

const js = createRequire(import.meta.url)('../../src/runners/fingerprint-js.cjs');

test('[OZ-009] sanitizeChanges clamps values to 80 characters, never keeps env values, hides secret-looking variables', () => {
  const big = 'x'.repeat(500);
  const out = sanitizeChanges([
    { kind: 'var', name: 'app.CACHE', before: '[]', after: big },
    { kind: 'var', name: 'app.API_TOKEN', before: 'old-secret', after: 'new-secret' },
    { kind: 'env', name: 'DB_PASSWORD', change: 'set', before: 'hunter2', after: 'hunter3', value: 'hunter3' },
    { kind: 'file', change: 'created', name: '.db' },
    { kind: 'cwd', before: '/a', after: '/b' },
    { kind: 'bogus' },
  ]);
  assert.equal(out.length, 5);
  assert.ok(out[0].after.length <= 80 && out[0].after.endsWith('…'));
  assert.equal(out[1].before, '<hidden>');
  assert.equal(out[1].after, '<hidden>');
  assert.deepEqual(out[2], { kind: 'env', name: 'DB_PASSWORD', change: 'set' });
  assert.ok(!JSON.stringify(out).includes('hunter'));
});

test('[OZ-009] describeChange / leakLines use the documented line formats', () => {
  assert.equal(describeChange({ kind: 'var', name: 'app_state.CACHE', before: '[]', after: "['item']" }), "changed: app_state.CACHE  [] → ['item']");
  assert.equal(describeChange({ kind: 'file', change: 'created', name: '.db' }), 'created file: .db');
  assert.equal(describeChange({ kind: 'file', change: 'deleted', name: 'a/b' }), 'deleted file: a/b');
  assert.equal(describeChange({ kind: 'env', name: 'FOO', change: 'unset' }), 'env unset: FOO');
  assert.equal(describeChange({ kind: 'cwd', before: '/a', after: '/b' }), 'cwd: /a → /b');
  const lines = leakLines({ changes: [{ kind: 'file', change: 'created', name: 'x', test: 'a > t1' }, { kind: 'file', change: 'created', name: 'y', test: 'a > t2' }] });
  assert.deepEqual(lines, ['created file: x   (by t1)', 'created file: y   (by t2)']);
});

test('[OZ-009] fingerprint-js: file tree diff skips node_modules/.git/__pycache__/.whoflaked and sees created, modified and deleted files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-fp-'));
  fs.writeFileSync(path.join(dir, 'keep.txt'), 'a');
  fs.writeFileSync(path.join(dir, 'gone.txt'), 'a');
  fs.writeFileSync(path.join(dir, 'edit.txt'), 'a');
  const before = js.snapshotFs(dir);
  fs.rmSync(path.join(dir, 'gone.txt'));
  fs.writeFileSync(path.join(dir, 'edit.txt'), 'longer');
  fs.writeFileSync(path.join(dir, '.db'), 'x');
  for (const d of ['node_modules', '.git', '__pycache__', '.whoflaked']) {
    fs.mkdirSync(path.join(dir, d));
    fs.writeFileSync(path.join(dir, d, 'noise'), 'x');
  }
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'sub', 'new.txt'), 'x');
  const diff = js.diffFs(before, js.snapshotFs(dir));
  assert.deepEqual(diff.map((d) => `${d.change} ${d.name}`), ['created .db', 'modified edit.txt', 'deleted gone.txt', 'created sub/new.txt']);
});

test('[OZ-009] fingerprint-js: env diff has names only; module exports diff is key-level for small objects and skips node_modules and tests', () => {
  const e = js.diffEnv({ A: '1', B: '2', C: '3' }, { A: '1', B: 'changed-secret', D: 'new-secret' });
  assert.deepEqual(e, [{ kind: 'env', name: 'B', change: 'changed' }, { kind: 'env', name: 'C', change: 'unset' }, { kind: 'env', name: 'D', change: 'set' }]);
  const root = path.join(os.tmpdir(), 'proj');
  const cache = (cacheObj, settings) => ({
    [path.join(root, 'src.js')]: { exports: { cache: cacheObj, settings, helper() {}, _private: [1] } },
    [path.join(root, 'node_modules', 'lib', 'index.js')]: { exports: { x: [] } },
    [path.join(root, '__tests__', 'a.test.js')]: { exports: { y: [] } },
  });
  const a = js.snapshotModules(cache([], { locale: 'en' }), root);
  const b = js.snapshotModules(cache(['item'], { locale: 'tr' }), root);
  assert.deepEqual([...a.keys()].sort(), ['src.cache', 'src.settings']);
  assert.deepEqual(js.diffModules(a, b), [
    { kind: 'var', name: 'src.cache', before: '[]', after: "['item']" },
    { kind: 'var', name: 'src.settings.locale', before: "'en'", after: "'tr'" },
  ]);
});

/** A fake session whose runner supports fingerprints and answers with canned records. */
function leakySession({ runnerName = 'pytest', orderControl = 'exact', records, files, behaviour, fingerprint = 'in-process' }) {
  const s = fakeSession({ files, behaviour, orderControl });
  s.runner.name = runnerName;
  s.runner.fingerprint = fingerprint;
  s.ctx = {};
  const exec = s.execute;
  s.execute = async (plan, kind) => {
    const r = await exec(plan, kind);
    if (plan.fingerprint) r.fingerprint = typeof records === 'function' ? records(plan, r) : records;
    return r;
  };
  return s;
}

const files = { 'a.test': ['setup', 'writes cache', 'reads cache', 'reads cache again'] };
const polluted = (id, before) => !(id !== 'a.test > writes cache' && id.startsWith('a.test > reads') && before.has('a.test > writes cache'));

test('[OZ-009] detect attaches investigation.leak for a confirmed culprit, with ONE extra run for the shared culprit', async () => {
  const s = leakySession({
    files, behaviour: polluted,
    records: [{ kind: 'fingerprint', id: 'a.test > writes cache', changes: [{ kind: 'var', name: 'app.CACHE', before: '[]', after: "['item']" }] }],
  });
  const r = await detect(s, { repeat: 1, shuffles: 6, seed: 3 });
  const victims = r.tests.filter((t) => t.category === 'victim');
  assert.ok(victims.length >= 1);
  for (const v of victims) {
    assert.equal(v.investigation.leak.status, 'measured');
    assert.deepEqual(v.investigation.leak.changes, [{ kind: 'var', name: 'app.CACHE', before: '[]', after: "['item']", test: 'a.test > writes cache' }]);
    assert.ok(v.investigation.leak.suggestion.code.includes('app.CACHE.clear()'));
  }
  assert.equal(s.calls.filter((c) => c.fingerprint).length, 1, 'one fingerprint run for the one culprit, however many victims');
  const run = s.calls.find((c) => c.fingerprint);
  assert.deepEqual(run.ids, ['a.test > writes cache', victims[0].id]);
});

test('[OZ-009] --no-fingerprint (fingerprint: false) and runners without support make no extra run', async () => {
  const records = [{ kind: 'fingerprint', id: 'a.test > writes cache', changes: [] }];
  const off = leakySession({ files, behaviour: polluted, records });
  const r1 = await detect(off, { repeat: 1, shuffles: 6, seed: 3, fingerprint: false });
  assert.equal(off.calls.filter((c) => c.fingerprint).length, 0);
  assert.ok(r1.tests.every((t) => !t.investigation || !t.investigation.leak));
  const none = leakySession({ files, behaviour: polluted, records, fingerprint: null });
  await detect(none, { repeat: 1, shuffles: 6, seed: 3 });
  assert.equal(none.calls.filter((c) => c.fingerprint).length, 0);
});

test('[OZ-009] unconfirmed or culprit-less investigations are not fingerprinted', async () => {
  const s = leakySession({ files, behaviour: polluted, records: [] });
  for (const inv of [
    { status: 'found', confirmed: false, culprits: ['a.test > writes cache'], target: 'x' },
    { status: 'budget', confirmed: false, culprits: [], candidates: ['a'], target: 'x' },
    { status: 'inconclusive', confirmed: false, culprits: [], target: 'x' },
    { status: 'found', confirmed: true, culprits: [], target: 'x' },
  ]) {
    await attachLeak(s, inv);
    assert.equal(inv.leak, undefined);
  }
  assert.equal(s.calls.length, 0);
});

test('[OZ-009] bisect attaches the leak too; a failed fingerprint run never breaks the report', async () => {
  const good = leakySession({ files, behaviour: polluted, records: [{ kind: 'fingerprint', id: 'a.test > writes cache', changes: [{ kind: 'file', change: 'created', name: '.db' }] }] });
  const res = await bisect(good, 'reads cache again', { shuffles: 6, seed: 3 });
  assert.equal(res.investigation.leak.changes[0].name, '.db');
  const bad = leakySession({ files, behaviour: polluted, records: () => { throw new Error('boom'); } });
  const r2 = await detect(bad, { repeat: 1, shuffles: 6, seed: 3 });
  const v = r2.tests.find((t) => t.category === 'victim');
  assert.equal(v.investigation.leak.status, 'unavailable');
  assert.match(v.investigation.leak.note, /boom/);
});

test('[OZ-009] no records for the culprit, or no changes: "unavailable" / "empty", never a made-up fingerprint', async () => {
  const none = leakySession({ files, behaviour: polluted, records: [] });
  const a = await measureLeak(none, { target: 'a.test > reads cache', culprits: ['a.test > writes cache'] });
  assert.equal(a.status, 'unavailable');
  const empty = leakySession({ files, behaviour: polluted, records: [{ kind: 'fingerprint', id: 'a.test > writes cache', changes: [] }] });
  const b = await measureLeak(empty, { target: 'a.test > reads cache', culprits: ['a.test > writes cache'] });
  assert.equal(b.status, 'empty');
  assert.deepEqual(b.changes, []);
});

test('[OZ-009] Vitest (external) runs the culprit alone and reports file changes of the whole run, with the reason for the limits', async () => {
  const s = leakySession({
    runnerName: 'vitest', orderControl: 'none', fingerprint: 'external', files, behaviour: polluted,
    records: [{ kind: 'file', change: 'created', name: '.db' }],
  });
  const leak = await measureLeak(s, { target: 'a.test > reads cache', culprits: ['a.test > writes cache'] });
  assert.equal(leak.mechanism, 'external-fs');
  assert.equal(leak.scope, 'run');
  assert.deepEqual(leak.covers, ['files']);
  assert.deepEqual(s.calls.find((c) => c.fingerprint).ids, ['a.test > writes cache']);
  assert.match(leak.note, /worker processes/);
});

test('[OZ-009] runner commands: Jest adds its setup file NEXT TO the project\'s own (never replaces); pytest and Vitest need no extra arguments', () => {
  const ctx = { cwd: '/proj', extraArgs: [], jestBin: '/x/jest.js', meta: new Map([['a > t', { file: '/proj/a.test.js', names: ['t'] }]]), fpSetup: ['/proj/own-setup.js', '/proj/other.js'] };
  const { args, env } = jest.command(ctx, { ids: ['a > t'], fingerprint: true }, os.tmpdir());
  const setups = args.filter((a) => a.startsWith('--setupFilesAfterEnv='));
  assert.equal(setups.length, 3);
  assert.equal(setups[0], '--setupFilesAfterEnv=/proj/own-setup.js');
  assert.equal(setups[1], '--setupFilesAfterEnv=/proj/other.js');
  assert.match(setups[2], /jest-fingerprint-setup\.cjs$/);
  assert.equal(env.WHOFLAKED_FP_MODE, 'setup');
  assert.equal(env.WHOFLAKED_FP_ROOT, '/proj');
  // No readable config: the reporter measures files and cwd instead.
  const fb = jest.command({ ...ctx, fpSetup: null }, { ids: ['a > t'], fingerprint: true }, os.tmpdir());
  assert.ok(!fb.args.some((a) => a.startsWith('--setupFilesAfterEnv')));
  assert.equal(fb.env.WHOFLAKED_FP_MODE, 'reporter');
  // A normal run is untouched.
  const normal = jest.command(ctx, { ids: ['a > t'] }, os.tmpdir());
  assert.ok(!normal.args.some((a) => a.includes('setupFilesAfterEnv')));
  assert.equal(normal.env.WHOFLAKED_FP_MODE, undefined);
  assert.equal(pytest.fingerprint, 'in-process');
  assert.equal(vitest.fingerprint, 'external');
  const py = pytest.command({ cwd: '/proj', extraArgs: [], pythonExe: 'python3' }, { ids: ['t.py::a'], fingerprint: true }, os.tmpdir());
  assert.ok(!py.args.includes('--setupFilesAfterEnv'));
});

test('[OZ-009] --no-fingerprint is a boolean flag, documented in --help', () => {
  assert.equal(parseArgs(['--no-fingerprint']).fingerprint, undefined);
  assert.equal(parseArgs(['--no-fingerprint'])['no-fingerprint'], true);
  assert.equal(parseArgs([])['no-fingerprint'], undefined);
});

test('[OZ-009] sanitizeChanges: DSN/DB_URL/jwt names and whole-dict reprs never leak, normal values stay visible', () => {
  const dict = "{'service': 'x', 'db': 'postgres://admin:hunter2pw@db.internal/prod', 'jwt': 'eyJhbGciOiJIUzI1NiJ9.SECRETJWT', 'password': 'pw-value', 'a': 1, 'b': 2, 'c': 3, 'd': 4}";
  const out = sanitizeChanges([
    { kind: 'var', name: 'app_state.DSN', before: 'https://abc123SENTRYKEY@sentry.io/1', after: 'x' },
    { kind: 'var', name: 'app.DB_URL', before: 'postgres://u:hunter2pw@h/d', after: 'postgres://u:hunter2pw@h/e' },
    { kind: 'var', name: 'app.jwt', before: 'a.b', after: 'c.d' },
    { kind: 'var', name: 'app_state.CONFIG', before: dict, after: dict.replace('service', 'svc') },
    { kind: 'var', name: 'app_state.CACHE', before: '[]', after: "['item']" },
    { kind: 'var', name: "app_state.SETTINGS['locale']", before: "'en'", after: "'tr'" },
    { kind: 'cwd', before: '/a', after: '/b' },
  ]);
  const text = JSON.stringify(out);
  for (const bad of ['hunter2pw', 'SENTRYKEY', 'SECRETJWT', 'pw-value']) assert.ok(!text.includes(bad), bad);
  assert.equal(out[0].before, '<hidden>');
  assert.equal(describeChange(out[4]), "changed: app_state.CACHE  [] → ['item']");
  assert.equal(describeChange(out[5]), "changed: app_state.SETTINGS['locale']  'en' → 'tr'");
  assert.ok(out[1].before.includes('db.internal') === false && out[1].before.includes('***@h/d'));
});

test('[OZ-009] fingerprint-js: a changed secret is still detected but never shown (module snapshot)', () => {
  const root = path.resolve('/proj');
  const mk = (pw) => ({ [path.join(root, 'm.js')]: { exports: { CONFIG: { password: pw, locale: 'en' }, DSN: 'https://k' + pw + '@s.io/1' } } });
  const out = js.diffModules(js.snapshotModules(mk('hunter2pw'), root), js.snapshotModules(mk('hunter3pw'), root));
  assert.ok(out.length >= 1);
  assert.ok(!JSON.stringify(out).match(/hunter[23]pw/), JSON.stringify(out));
});
