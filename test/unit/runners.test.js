import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { jest } from '../../src/runners/jest.js';
import { vitest } from '../../src/runners/vitest.js';
import { pytest } from '../../src/runners/pytest.js';
import { jsTestId, keepOptionArgs, MAX_ARG_CHARS, argsLength } from '../../src/runners/common.js';
import { run } from '../../src/util/proc.js';

const require = createRequire(import.meta.url);
const POSIX = process.platform !== 'win32';

function bigCtx(extraArgs = []) {
  const meta = new Map();
  const ids = [];
  for (let i = 0; i < 1000; i++) {
    const file = `/proj/test/group${i % 20}/some-long-directory-name/feature-${i % 20}.test.js`;
    const names = ['a fairly long describe block name for the suite', `a very long test name number ${i} ${'x'.repeat(60)}`];
    const id = jsTestId('/proj', file, names);
    meta.set(id, { file, names });
    ids.push(id);
  }
  return { ctx: { cwd: '/proj', extraArgs, jestBin: '/j/jest.js', vitestBin: '/v/vitest.mjs', meta, pythonExe: 'python3' }, ids };
}

test('[OZ-008] keepOptionArgs keeps options and their separate values, drops paths', () => {
  assert.deepEqual(keepOptionArgs(['--config', 'c/j.js', 'tests/a.js', '-x']), ['--config', 'c/j.js', '-x']);
  assert.deepEqual(keepOptionArgs(['--config=c.js', 'tests/a.js']), ['--config=c.js']);
  assert.deepEqual(keepOptionArgs(['tests/a.js', '-p', 'myplug']), ['-p', 'myplug']);
  assert.deepEqual(keepOptionArgs([]), []);
});

test('[OZ-008] targeted commands keep options after -- and drop path filters', () => {
  const { ctx, ids } = bigCtx(['--config', 'config/x.js', 'some/path']);
  const small = ids.slice(0, 2);
  for (const r of [jest, vitest]) {
    const { args } = r.command(ctx, { ids: small }, os.tmpdir());
    assert.ok(args.includes('--config') && args.includes('config/x.js'), r.name);
    assert.ok(!args.includes('some/path'), r.name);
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-unit-'));
  const py = pytest.command({ ...ctx, extraArgs: ['-p', 'myplug', 'tests/x.py'] }, { ids: ['tests/test_a.py::t'] }, tmp);
  assert.ok(py.args.join(' ').includes('-p myplug') && !py.args.includes('tests/x.py'));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('[OZ-008] 1000 long-named tests: Jest and Vitest drop -t instead of throwing', () => {
  const { ctx, ids } = bigCtx();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-unit-'));
  for (const [r, plan] of [[jest, { ids, seed: 1 }], [vitest, { ids, seed: 1 }]]) {
    const { args } = r.command(ctx, plan, tmp);
    assert.ok(!args.includes('-t'), r.name);
    assert.ok(argsLength(args) <= MAX_ARG_CHARS, `${r.name} ${argsLength(args)}`);
  }
  const few = r2(ctx, ids.slice(0, 3));
  assert.ok(few.includes('-t'));
  fs.rmSync(tmp, { recursive: true, force: true });
  function r2(c, i) { return jest.command(c, { ids: i }, tmp).args; }
});

test('[OZ-008] pytest drops file arguments when they are too long; env is hardened', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-unit-'));
  const ids = [];
  for (let i = 0; i < 1000; i++) ids.push(`tests/${'d'.repeat(60)}/test_module_${i}.py::test_${i}`);
  const { args, env } = pytest.command({ cwd: '/proj', extraArgs: [], pythonExe: 'python3', hasXdist: false }, { ids }, tmp);
  assert.ok(argsLength(args) <= MAX_ARG_CHARS);
  assert.ok(!args.some((a) => a.endsWith('.py')));
  assert.equal(env.PYTHONDONTWRITEBYTECODE, '1');
  assert.ok(args.includes('--continue-on-collection-errors'));
  assert.ok(args.join(' ').includes('-p no:rerunfailures'));
  const short = pytest.command({ cwd: '/proj', extraArgs: [], pythonExe: 'python3' }, { ids: ids.slice(0, 2) }, tmp);
  assert.ok(short.args.some((a) => a.endsWith('test_module_0.py')));
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('[OZ-008] vitest always runs with --retry=0', () => {
  const { ctx } = bigCtx(['--retry=2']);
  assert.equal(vitest.command(ctx, {}, os.tmpdir()).args.at(-1), '--retry=0');
});

test('[OZ-008] jsTestId escapes " > " inside names so ids cannot collide', () => {
  const a = jsTestId('/p', '/p/a.test.js', ['x > y']);
  const b = jsTestId('/p', '/p/a.test.js', ['x', 'y']);
  assert.notEqual(a, b);
  assert.equal(a, 'a.test.js > x \\> y');
});

test('[OZ-008] jest reporter marks a test that passed only after retries as failed', () => {
  const file = path.join(os.tmpdir(), `wf-rep-${process.pid}.jsonl`);
  process.env.WHOFLAKED_OUT = file;
  const Reporter = require('../../src/runners/jest-reporter.cjs');
  const rep = new Reporter();
  const mk = (title, invocations) => ({ ancestorTitles: [], title, status: 'passed', invocations, duration: 1, failureMessages: [] });
  rep.onTestResult({ path: '/p/a.test.js' }, { testResults: [mk('flaky', 3), mk('steady', 1)] });
  delete process.env.WHOFLAKED_OUT;
  const recs = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  fs.rmSync(file, { force: true });
  assert.equal(recs[0].status, 'failed');
  assert.match(recs[0].error, /passed only after 2 retries/);
  assert.equal(recs[1].status, 'passed');
});

test('[OZ-008] run(): timeout kills the whole tree and returns quickly', { skip: !POSIX }, async () => {
  const r = await run('sh', ['-c', 'sleep 8 & sleep 8 & wait'], { timeoutMs: 1000 });
  assert.equal(r.timedOut, true);
  assert.ok(r.ms < 3000, `took ${r.ms} ms`);
});

test('[OZ-008] run(): settles after exit even if a grandchild keeps the pipes open', { skip: !POSIX }, async () => {
  const r = await run('sh', ['-c', 'echo hello; sleep 8 &'], {});
  assert.equal(r.code, 0);
  assert.match(r.stdout, /hello/);
  assert.ok(r.ms < 3000, `took ${r.ms} ms`);
});
