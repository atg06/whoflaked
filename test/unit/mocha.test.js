import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { mocha } from '../../src/runners/mocha.js';
import { jsTestId, MAX_ARG_CHARS, argsLength } from '../../src/runners/common.js';

const require = createRequire(import.meta.url);
const RUNNERS = path.resolve('src/runners');

function ctxFor(tests, extraArgs = []) {
  const meta = new Map();
  const ids = [];
  for (const [file, ...names] of tests) {
    const id = jsTestId('/proj', file, names);
    meta.set(id, { file, names });
    ids.push(id);
  }
  return { ctx: { cwd: '/proj', extraArgs, mochaBin: '/proj/node_modules/mocha/bin/mocha.js', meta }, ids };
}
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wf-mocha-unit-'));
const valueOf = (args, flag) => args[args.indexOf(flag) + 1];

test('[OZ-011] mocha: adapter shape', () => {
  assert.equal(mocha.name, 'mocha');
  assert.equal(mocha.candidateScope, 'all');
  assert.equal(mocha.orderControl, 'files');
  assert.equal(mocha.canShuffle, true);
});

test('[OZ-011] mocha: a full run uses our reporter, a sorted file list and the user arguments', () => {
  const { ctx } = ctxFor([], ['--config', 'c/m.cjs', 'test/only.js']);
  const { cmd, args, env } = mocha.command(ctx, { ids: null, seed: null }, tmpDir());
  assert.equal(cmd, process.execPath);
  assert.equal(args[0], ctx.mochaBin);
  assert.equal(valueOf(args, '--reporter'), path.join(RUNNERS, 'mocha-reporter.cjs'));
  assert.equal(valueOf(args, '--require'), path.join(RUNNERS, 'mocha-shuffle.cjs'));
  for (const f of ['--no-parallel', '--no-bail', '--exit', '--sort']) assert.ok(args.includes(f), f);
  assert.deepEqual(args.slice(-3), ['--config', 'c/m.cjs', 'test/only.js']);
  assert.equal(env.WHOFLAKED_SEED, undefined);
  assert.equal(env.WHOFLAKED_FILE_ORDER, undefined);
});

test('[OZ-011] mocha: a seed goes to the shuffle hook through the environment, not to Mocha', () => {
  const { ctx } = ctxFor([]);
  const { args, env } = mocha.command(ctx, { ids: null, seed: 1234 }, tmpDir());
  assert.equal(env.WHOFLAKED_SEED, '1234');
  assert.ok(!args.some((a) => /seed|random|shuffle/i.test(a) && !a.endsWith('mocha-shuffle.cjs')));
});

test('[OZ-011] mocha: an ordered subset lists files in order, selects tests with an exact --grep, drops path filters', () => {
  const { ctx, ids } = ctxFor([
    ['/proj/test/b.test.js', 'suite (x)', 'does a.b + c'],
    ['/proj/test/a.test.js', 'other', 'nested', 'works'],
    ['/proj/test/b.test.js', 'top-level test'],
  ], ['--config', 'c/m.cjs', 'test/some-path.js', '--timeout', '9999']);
  const tmp = tmpDir();
  const { args, env } = mocha.command(ctx, { ids, seed: null }, tmp);
  assert.deepEqual(JSON.parse(fs.readFileSync(env.WHOFLAKED_FILE_ORDER, 'utf8')), ['/proj/test/b.test.js', '/proj/test/a.test.js']);
  assert.deepEqual(args.filter((a) => a.startsWith('--spec=')), ['--spec=/proj/test/b.test.js', '--spec=/proj/test/a.test.js']);
  assert.ok(!args.includes('--sort'), '--sort would undo the order');
  assert.ok(args.includes('--config') && args.includes('c/m.cjs') && args.includes('--timeout') && args.includes('9999'));
  assert.ok(!args.includes('test/some-path.js'));
  const grep = valueOf(args, '--grep');
  assert.match(grep, /^\/\^\(\?:.*\)\$\/$/);
  const re = new RegExp(grep.slice(1, -1));
  // Mocha joins the titles with a single space.
  assert.ok(re.test('suite (x) does a.b + c'));
  assert.ok(re.test('other nested works'));
  assert.ok(re.test('top-level test'));
  assert.ok(!re.test('suite (x) does aXb + c'), 'regex characters in titles are escaped');
  assert.ok(!re.test('top-level test again'), 'anchored');
  assert.ok(!re.test('prefix suite (x) does a.b + c'), 'anchored');
  assert.equal(env.WHOFLAKED_SEED, undefined);
});

test('[OZ-011] mocha: a seeded subset sets both the file order and the seed', () => {
  const { ctx, ids } = ctxFor([['/proj/test/a.test.js', 'a', 'x'], ['/proj/test/a.test.js', 'a', 'y']]);
  const { env } = mocha.command(ctx, { ids, seed: 7 }, tmpDir());
  assert.ok(env.WHOFLAKED_FILE_ORDER);
  assert.equal(env.WHOFLAKED_SEED, '7');
});

test('[OZ-011] mocha: 1000 long-named tests: --grep is dropped, whole files run, the command line fits', () => {
  const rows = [];
  for (let i = 0; i < 1000; i++) rows.push([`/proj/test/group${i % 20}/feature-${i % 20}.test.js`, 'a fairly long describe block name for the suite', `a very long test name number ${i} ${'x'.repeat(60)}`]);
  const { ctx, ids } = ctxFor(rows);
  const { args } = mocha.command(ctx, { ids, seed: 1 }, tmpDir());
  assert.ok(!args.includes('--grep'));
  assert.ok(argsLength(args) <= MAX_ARG_CHARS, String(argsLength(args)));
  const small = mocha.command(ctx, { ids: ids.slice(0, 3), seed: 1 }, tmpDir());
  assert.ok(small.args.includes('--grep'));
});

test('[OZ-011] mocha: normalize builds the same ids as Jest and Vitest', () => {
  const { ctx } = ctxFor([]);
  const t = mocha.normalize(ctx, { file: '/proj/test/a.test.js', names: ['suite', 'a > b'] });
  assert.equal(t.id, 'test/a.test.js > suite > a \\> b');
  assert.deepEqual(t.names, ['suite', 'a > b']);
});

test('[OZ-011] mocha: setup explains a missing or too old Mocha', async () => {
  const dir = fs.realpathSync.native(tmpDir()); // require.resolve returns real paths
  fs.writeFileSync(path.join(dir, 'package.json'), '{}');
  await assert.rejects(() => mocha.setup({ cwd: dir }), /Mocha is not installed/);
  const pkg = path.join(dir, 'node_modules', 'mocha');
  fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'mocha', version: '9.2.2', bin: { mocha: './bin/mocha.js' } }));
  await assert.rejects(() => mocha.setup({ cwd: dir }), /Mocha 10 or newer.*9\.2\.2/);
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'mocha', version: '10.4.0', bin: { mocha: './bin/mocha.js' } }));
  const ctx = { cwd: dir };
  assert.deepEqual(await mocha.setup(ctx), { version: '10.4.0' });
  assert.equal(ctx.mochaBin, path.join(pkg, 'bin', 'mocha.js'));
});

function fakeRunner(events) {
  const r = new EventEmitter();
  r.fire = () => events.forEach(([name, ...a]) => r.emit(name, ...a));
  return r;
}
const mkTest = (title, extra = {}) => ({
  title, file: '/proj/test/a.test.js', duration: 3, titlePath: () => ['suite', title], fullTitle: () => `suite ${title}`, currentRetry: () => 0, ...extra,
});

test('[OZ-011] mocha reporter: writes one JSON line per test in order, a diff in the error, and the end marker', () => {
  const out = path.join(tmpDir(), 'out.jsonl');
  process.env.WHOFLAKED_OUT = out;
  try {
    const Reporter = require('../../src/runners/mocha-reporter.cjs');
    const runner = fakeRunner([
      ['pass', mkTest('p')],
      ['fail', mkTest('f'), Object.assign(new Error('\u001b[31mExpected values to be strictly equal:\n\n3.5 !== 3\n'), { expected: 3, actual: 3.5 })],
      ['pending', mkTest('s')],
      ['pass', mkTest('r', { currentRetry: () => 2 })],
      ['end'],
    ]);
    new Reporter(runner);
    runner.fire();
    const recs = fs.readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(recs.map((r) => r.kind), ['test', 'test', 'test', 'test', 'end']);
    assert.deepEqual(recs.slice(0, 4).map((r) => r.status), ['passed', 'failed', 'skipped', 'failed']);
    assert.deepEqual(recs[0].names, ['suite', 'p']);
    assert.equal(recs[0].file, '/proj/test/a.test.js');
    assert.equal(recs[1].error, 'Expected values to be strictly equal (expected 3, received 3.5)');
    assert.equal(recs[3].error, 'passed only after 2 retries');
  } finally {
    delete process.env.WHOFLAKED_OUT;
  }
});

test('[OZ-011] mocha reporter: a failing beforeEach fails the test it was for; a failing before-all hook is a file error', () => {
  const out = path.join(tmpDir(), 'out.jsonl');
  process.env.WHOFLAKED_OUT = out;
  try {
    const Reporter = require('../../src/runners/mocha-reporter.cjs');
    const parent = { fullTitle: () => 'suite', file: '/proj/test/a.test.js' };
    const runner = fakeRunner([
      ['fail', { type: 'hook', title: '"beforeEach" hook', parent, ctx: { currentTest: mkTest('victim') } }, new Error('db down')],
      ['fail', { type: 'hook', title: '"before all" hook', parent, ctx: {}, file: '/proj/test/a.test.js' }, new Error('no network')],
    ]);
    new Reporter(runner);
    runner.fire();
    const recs = fs.readFileSync(out, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(recs[0].kind, 'test');
    assert.equal(recs[0].status, 'failed');
    assert.match(recs[0].error, /beforeEach.*db down/);
    assert.equal(recs[1].kind, 'file-error');
    assert.match(recs[1].error, /no network/);
  } finally {
    delete process.env.WHOFLAKED_OUT;
  }
});

// A tree shaped like Mocha's: root suite with suites and tests that remember their file.
function tree() {
  const t = (file, title) => ({ file, title });
  const s = (file, title, tests = [], suites = []) => ({ file, title, tests, suites });
  const root = { parent: undefined, tests: [t('/p/a.js', 'root-a')], suites: [] };
  root.suites = [
    s('/p/a.js', 'A1', ['a1x', 'a1y', 'a1z'].map((n) => t('/p/a.js', n))),
    s('/p/a.js', 'A2', ['a2x', 'a2y'].map((n) => t('/p/a.js', n))),
    s('/p/b.js', 'B1', ['b1x', 'b1y', 'b1z'].map((n) => t('/p/b.js', n))),
    s('/p/c.js', 'C1', ['c1x', 'c1y'].map((n) => t('/p/c.js', n))),
  ];
  for (const x of root.suites) x.parent = root;
  return root;
}
function applyHook(root, env) {
  const saved = {};
  for (const k of ['WHOFLAKED_SEED', 'WHOFLAKED_FILE_ORDER']) { saved[k] = process.env[k]; delete process.env[k]; }
  Object.assign(process.env, env);
  try {
    const hooks = require('../../src/runners/mocha-shuffle.cjs').mochaHooks;
    hooks.beforeAll.call({ test: { parent: root.suites[0] } });
  } finally {
    for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
  return root;
}
const titles = (r) => r.suites.map((s) => s.title);

test('[OZ-011] mocha shuffle hook: does nothing without WHOFLAKED_SEED or WHOFLAKED_FILE_ORDER', () => {
  const r = applyHook(tree(), {});
  assert.deepEqual(titles(r), ['A1', 'A2', 'B1', 'C1']);
});

test('[OZ-011] mocha shuffle hook: the same seed gives the same order, files stay together, nothing is lost', () => {
  const orders = new Set();
  for (let seed = 1; seed <= 12; seed++) {
    const a = applyHook(tree(), { WHOFLAKED_SEED: String(seed) });
    const b = applyHook(tree(), { WHOFLAKED_SEED: String(seed) });
    assert.deepEqual(titles(a), titles(b));
    assert.deepEqual(a.suites.map((s) => s.tests.map((x) => x.title)), b.suites.map((s) => s.tests.map((x) => x.title)));
    assert.deepEqual([...titles(a)].sort(), ['A1', 'A2', 'B1', 'C1']);
    assert.deepEqual(a.suites.find((s) => s.title === 'A1').tests.map((x) => x.title).sort(), ['a1x', 'a1y', 'a1z']);
    const files = a.suites.map((s) => s.file);
    const runs = files.filter((f, i) => f !== files[i - 1]);
    assert.equal(runs.length, new Set(files).size, `files interleaved for seed ${seed}: ${files}`);
    orders.add(JSON.stringify([titles(a), a.suites.map((s) => s.tests.map((x) => x.title))]));
  }
  assert.ok(orders.size > 3, 'different seeds should give different orders');
});

test('[OZ-011] mocha shuffle hook: a file list keeps only those files, in that order (also against a .mocharc spec that loaded more)', () => {
  const list = path.join(tmpDir(), 'order.json');
  fs.writeFileSync(list, JSON.stringify(['/p/c.js', '/p/a.js']));
  const r = applyHook(tree(), { WHOFLAKED_FILE_ORDER: list });
  assert.deepEqual(titles(r), ['C1', 'A1', 'A2']);
  assert.deepEqual(r.suites[1].tests.map((x) => x.title), ['a1x', 'a1y', 'a1z'], 'definition order kept inside a file');
  // With a seed too: file order fixed, content shuffled.
  let moved = false;
  for (let seed = 1; seed <= 8; seed++) {
    const s = applyHook(tree(), { WHOFLAKED_FILE_ORDER: list, WHOFLAKED_SEED: String(seed) });
    assert.deepEqual(s.suites.map((x) => x.file), s.suites.map((x) => x.file).sort((a, b) => ['/p/c.js', '/p/a.js'].indexOf(a) - ['/p/c.js', '/p/a.js'].indexOf(b)));
    assert.deepEqual([...titles(s)].sort(), ['A1', 'A2', 'C1']);
    if (s.suites.find((x) => x.title === 'A1').tests.map((x) => x.title).join() !== 'a1x,a1y,a1z') moved = true;
  }
  assert.ok(moved);
});
