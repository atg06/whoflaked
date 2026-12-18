import path from 'node:path';
import os from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, main, bisectExitCode, detectExitCode } from '../../src/cli.js';

test('[OZ-007] parses flags, inline values and passthrough', () => {
  const o = parseArgs(['bisect', 'my test', '--repeat', '4', '--seed=9', '--json', '--html', 'out.html', '--', '-k', 'fast']);
  assert.deepEqual(o._, ['bisect', 'my test']);
  assert.equal(o.repeat, '4');
  assert.equal(o.seed, '9');
  assert.equal(o.json, true);
  assert.equal(o.html, 'out.html');
  assert.deepEqual(o.passthrough, ['-k', 'fast']);
});

test('[OZ-007] --html without a file name is a boolean', () => {
  assert.equal(parseArgs(['--html', '--json']).html, true);
});

test('[OZ-007] rejects unknown options and missing values', () => {
  assert.throws(() => parseArgs(['--nope']), /Unknown option/);
  assert.throws(() => parseArgs(['--repeat']), /needs a value/);
  assert.throws(() => parseArgs(['--repeat', '--json']), /needs a value/);
});

function sink() {
  let text = '';
  return { write: (s) => { text += s; }, isTTY: false, get text() { return text; } };
}

test('[OZ-007] main: --help and --version exit 0', async () => {
  const out = sink();
  assert.equal(await main(['--help'], { stdout: out, stderr: sink() }), 0);
  assert.match(out.text, /Usage/);
  const v = sink();
  assert.equal(await main(['--version'], { stdout: v, stderr: sink() }), 0);
  assert.match(v.text, /^\d+\.\d+\.\d+/);
});

test('[OZ-007] main: usage errors exit 2 with a message', async () => {
  const err = sink();
  assert.equal(await main(['--fail-on', 'sometimes', '--cwd', '.'], { stdout: sink(), stderr: err }), 2);
  assert.match(err.text, /--fail-on/);
  const err2 = sink();
  assert.equal(await main(['--repeat', '0'], { stdout: sink(), stderr: err2 }), 2);
});

test('[OZ-007] main: unknown project folder exits 2', async () => {
  const err = sink();
  assert.equal(await main(['--cwd', '/definitely/not/here'], { stdout: sink(), stderr: err }), 2);
  assert.match(err.text, /No such folder/);
});

test('[OZ-007] empty values are usage errors (--html=, --fail-on=, --out=)', async () => {
  for (const a of ['--html=', '--fail-on=', '--out=', '--seed=']) {
    assert.throws(() => parseArgs([a]), /needs a value/, a);
    const err = sink();
    assert.equal(await main([a], { stdout: sink(), stderr: err }), 2, a);
  }
});

test('[OZ-007] --html without a .html file name explains what is expected', async () => {
  assert.throws(() => parseArgs(['--html', 'report']), /--html expects a file ending in \.html/);
  assert.throws(() => parseArgs(['--html=report']), /--html expects a file ending in \.html/);
  const err = sink();
  assert.equal(await main(['--html', 'report'], { stdout: sink(), stderr: err }), 2);
  assert.match(err.text, /--html expects a file ending in \.html/);
  // Still fine: a flag next, a .html file, or the bisect test name.
  assert.equal(parseArgs(['--html', '--json']).html, true);
  assert.equal(parseArgs(['--html', 'r.HTML']).html, 'r.HTML');
  const o = parseArgs(['bisect', '--html', 'my test']);
  assert.equal(o.html, true);
  assert.deepEqual(o._, ['bisect', 'my test']);
  assert.equal(parseArgs(['bisect', '--html', 'mytest']).html, true);
});

test('[OZ-007] --seed outside 1..2147483647 is a usage error', async () => {
  for (const seed of ['0', '-5', '2147483648', '1.5', 'abc']) {
    const err = sink();
    assert.equal(await main(['--seed', seed, '--cwd', '.'], { stdout: sink(), stderr: err }), 2, seed);
    assert.match(err.text, /--seed must be a whole number between 1 and 2147483647/, seed);
  }
});

test('[OZ-007] bisect exit code follows --fail-on', () => {
  const table = {
    flaky: { victim: 1, brittle: 1, nondeterministic: 1, broken: 0, stable: 0 },
    order: { victim: 1, brittle: 1, nondeterministic: 0, broken: 0, stable: 0 },
    any: { victim: 1, brittle: 1, nondeterministic: 1, broken: 1, stable: 0 },
    none: { victim: 0, brittle: 0, nondeterministic: 0, broken: 0, stable: 0 },
  };
  for (const [failOn, row] of Object.entries(table)) {
    for (const [verdict, code] of Object.entries(row)) assert.equal(bisectExitCode(verdict, failOn), code, `${failOn}/${verdict}`);
  }
});

test('[OZ-007] detect exits non-zero when files could not be loaded, unless --fail-on none', () => {
  const clean = { totals: { victim: 0, brittle: 0, nondeterministic: 0, broken: 0 }, fileErrors: [] };
  const withErrors = { ...clean, fileErrors: [{ file: 'a.test.js', error: 'boom' }] };
  for (const failOn of ['flaky', 'order', 'any']) {
    assert.equal(detectExitCode(clean, failOn), 0, failOn);
    assert.equal(detectExitCode(withErrors, failOn), 1, failOn);
  }
  assert.equal(detectExitCode(withErrors, 'none'), 0);
  assert.equal(detectExitCode({ ...clean, totals: { ...clean.totals, broken: 1 } }, 'flaky'), 0);
  assert.equal(detectExitCode({ ...clean, totals: { ...clean.totals, broken: 1 } }, 'any'), 1);
});

test('[OZ-012] parses --baseline, --limit and --junit; history is a command', () => {
  const o = parseArgs(['history', '--limit', '5', '--json']);
  assert.deepEqual(o._, ['history']);
  assert.equal(o.limit, '5');
  const d = parseArgs(['--baseline', 'old.json', '--fail-on=new', '--junit', 'j.xml']);
  assert.equal(d.baseline, 'old.json');
  assert.equal(d['fail-on'], 'new');
  assert.equal(d.junit, 'j.xml');
});

test('[OZ-012] --fail-on new needs --baseline and detect', async () => {
  const e1 = sink();
  assert.equal(await main(['--fail-on', 'new', '--cwd', '.'], { stdout: sink(), stderr: e1 }), 2);
  assert.match(e1.text, /needs --baseline/);
  const e2 = sink();
  assert.equal(await main(['bisect', 'x', '--fail-on', 'new', '--baseline', 'b.json', '--cwd', '.'], { stdout: sink(), stderr: e2 }), 2);
  assert.match(e2.text, /only works with detect/);
});

test('[OZ-012] unreadable --baseline is a usage error', async () => {
  const e = sink();
  assert.equal(await main(['--baseline', '/no/such/report.json', '--cwd', '.'], { stdout: sink(), stderr: e }), 2);
  assert.match(e.text, /--baseline/);
});

test('[OZ-012] detectExitCode: fail-on new looks only at tests new since the baseline', () => {
  const rep = (n) => ({ totals: { victim: 1, brittle: 0, nondeterministic: 0, broken: 0 }, fileErrors: [], baseline: { new: Array(n).fill({}) } });
  assert.equal(detectExitCode(rep(0), 'new'), 0);
  assert.equal(detectExitCode(rep(1), 'new'), 1);
});

test('[OZ-012] main: history on an empty folder exits 0', async () => {
  const out = sink();
  assert.equal(await main(['history', '--cwd', os.tmpdir(), '--out', path.join(os.tmpdir(), 'wf-no-history-here')], { stdout: out, stderr: sink() }), 0);
  assert.match(out.text, /No history yet/);
});

test('[OZ-007] bisect --test takes names that start with "-" (space and = forms)', () => {
  assert.equal(parseArgs(['bisect', '--test', '-x']).test, '-x');
  assert.equal(parseArgs(['bisect', '--test=-x']).test, '-x');
  assert.equal(parseArgs(['bisect', '--test=--out=/x']).test, '--out=/x');
  assert.equal(parseArgs(['bisect', '--test', '--out=/x', '--json']).test, '--out=/x');
  assert.throws(() => parseArgs(['bisect', '--test=']), /needs a value/);
  assert.throws(() => parseArgs(['bisect', '--test']), /needs a value/);
});

test('[OZ-007] bisect positional form still works; --test and a positional together, or --test on detect, is a usage error', async () => {
  assert.deepEqual(parseArgs(['bisect', 'my test'])._, ['bisect', 'my test']);
  for (const argv of [['bisect', 'a', '--test=b'], ['--test=b']]) {
    const e = sink();
    assert.equal(await main([...argv, '--cwd', '.'], { stdout: sink(), stderr: e }), 2);
    assert.match(e.text, /--test|either/);
  }
});

test('[OZ-007] main: bisect --test=-x reaches the bisect command with the name intact (no "Unknown option")', async () => {
  const e = sink();
  await main(['bisect', '--test=-x', '--cwd', '/nonexistent-dir-wf'], { stdout: sink(), stderr: e });
  assert.match(e.text, /No such folder/);
  assert.doesNotMatch(e.text, /Unknown option/);
});
