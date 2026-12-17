import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { go, stripFlags, splitArgs, goVersionNumbers } from '../../src/runners/go.js';

const WRAPPER = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'runners', 'go-json.mjs');
const P = 'example.com/app/';

function ctxWith(ids, extraArgs = []) {
  const meta = new Map();
  for (const id of ids) {
    const [file, name] = id.split('::');
    meta.set(id, { file, names: [name] });
  }
  return { cwd: '/proj', extraArgs, meta, goBin: 'go' };
}

test('[OZ-011] go: adapter declares package-level scope and no order control', () => {
  assert.equal(go.name, 'go');
  assert.equal(go.candidateScope, 'same-file');
  assert.equal(go.orderControl, 'none');
  assert.equal(go.canShuffle, true);
});

test('[OZ-011] go: full run is `go test -json -count=1 ./...`, shuffled with -shuffle=<seed>', () => {
  const plain = go.command(ctxWith([]), { ids: null, seed: null });
  assert.equal(plain.cmd, process.execPath);
  assert.ok(plain.args[0].endsWith('go-json.mjs'));
  assert.deepEqual(plain.args.slice(1), ['go', 'test', '-json', '-count=1', '-vet=off', './...']);
  const shuffled = go.command(ctxWith([]), { ids: null, seed: 1234 });
  assert.ok(shuffled.args.includes('-shuffle=1234'));
  assert.equal(shuffled.args.at(-1), './...');
});

test('[OZ-011] go: user packages replace ./..., user -count/-shuffle/-json are dropped, others kept', () => {
  const { args } = go.command(ctxWith([], ['-race', './store', '-tags', 'integ', '-count=5', '-shuffle', 'on']), { ids: null, seed: 3 });
  assert.ok(args.includes('-race') && args.includes('-tags') && args.includes('integ'));
  assert.ok(!args.includes('-count=5') && !args.includes('on'));
  assert.ok(args.includes('./store') && !args.includes('./...'));
  assert.equal(args.filter((a) => a.startsWith('-shuffle')).length, 1);
});

test('[OZ-011] go: a subset runs its packages with an anchored -run over top-level test names', () => {
  const a = `${P}store::TestStoresItem`;
  const b = `${P}store::TestReportsSizeZero`;
  const c = `${P}settings::TestSwitches`;
  const { args } = go.command(ctxWith([a, b, c], ['-run', 'Other', './elsewhere', '-race']), { ids: [a, b, c, a], seed: 9 });
  const run = args[args.indexOf('-run') + 1];
  assert.equal(run, '^(?:TestStoresItem|TestReportsSizeZero|TestSwitches)$');
  assert.equal(args.filter((x) => x === '-run').length, 1); // the user's -run is gone
  assert.ok(args.includes('-race') && args.includes('-shuffle=9'));
  assert.deepEqual(args.slice(-2), [`${P}store`, `${P}settings`]); // packages last, once each, user package gone
  assert.ok(!args.includes('./elsewhere'));
});

test('[OZ-011] go: a subset too long for one command line runs whole packages instead of -run', () => {
  const ids = [];
  for (let i = 0; i < 2000; i++) ids.push(`${P}pkg${i % 5}::Test${'X'.repeat(40)}${i}`);
  const { args } = go.command(ctxWith(ids), { ids, seed: null });
  assert.ok(!args.includes('-run'));
  assert.equal(args.filter((a) => a.startsWith(P)).length, 5);
});

test('[OZ-011] go: normalize makes package::Test ids and uses the package as the file', () => {
  const t = go.normalize({ cwd: '/proj' }, { file: `${P}store`, names: ['TestA'] });
  assert.deepEqual(t, { id: `${P}store::TestA`, file: `${P}store`, names: ['TestA'] });
});

test('[OZ-011] go: helpers split arguments and parse versions', () => {
  assert.deepEqual(splitArgs(['-race', './a', '-tags', 'x', '-run=Foo', './b']), { options: ['-race', '-tags', 'x', '-run=Foo'], packages: ['./a', './b'] });
  assert.deepEqual(stripFlags(['-run', 'X', '-v', '-count=1', '-shuffle', 'on', '-tags', 'y'], ['run', 'count', 'shuffle']), ['-v', '-tags', 'y']);
  assert.deepEqual(goVersionNumbers('go version go1.24.7 linux/amd64'), { major: 1, minor: 24, version: '1.24.7' });
  assert.equal(goVersionNumbers('nonsense'), null);
});

// The wrapper is fed a fake `go test -json` (a Node script), so this runs without Go.
function convert(events, { exit = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-gojson-'));
  const fake = path.join(dir, 'fake.mjs');
  fs.writeFileSync(fake, `for (const e of ${JSON.stringify(events)}) console.log(typeof e === 'string' ? e : JSON.stringify(e));\nprocess.exit(${exit});\n`);
  const out = path.join(dir, 'out.jsonl');
  const r = spawnSync(process.execPath, [WRAPPER, process.execPath, fake], { env: { ...process.env, WHOFLAKED_OUT: out }, encoding: 'utf8' });
  const recs = fs.existsSync(out) ? fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  fs.rmSync(dir, { recursive: true, force: true });
  return { recs, code: r.status };
}

test('[OZ-011] go-json: top-level tests in completion order, sub-tests folded in, first useful error line', () => {
  const pkg = 'example.com/app/store';
  const { recs, code } = convert([
    { Action: 'start', Package: pkg },
    { Action: 'run', Package: pkg, Test: 'TestA' },
    { Action: 'run', Package: pkg, Test: 'TestA/sub' },
    { Action: 'output', Package: pkg, Test: 'TestA/sub', Output: '    a_test.go:12: boom\n' },
    { Action: 'fail', Package: pkg, Test: 'TestA/sub', Elapsed: 0 },
    { Action: 'output', Package: pkg, Test: 'TestA', Output: '--- FAIL: TestA (0.00s)\n' },
    { Action: 'fail', Package: pkg, Test: 'TestA', Elapsed: 0.01 },
    { Action: 'run', Package: pkg, Test: 'TestB' },
    { Action: 'pass', Package: pkg, Test: 'TestB', Elapsed: 0 },
    { Action: 'run', Package: pkg, Test: 'TestC' },
    { Action: 'skip', Package: pkg, Test: 'TestC', Elapsed: 0 },
    { Action: 'fail', Package: pkg, Elapsed: 0.02 },
  ], { exit: 1 });
  assert.equal(code, 1);
  const tests = recs.filter((r) => r.kind === 'test');
  assert.deepEqual(tests.map((r) => [r.names[0], r.status]), [['TestA', 'failed'], ['TestB', 'passed'], ['TestC', 'skipped']]);
  assert.equal(tests[0].file, pkg);
  assert.match(tests[0].error, /a_test\.go:12: boom/);
  assert.equal(recs.filter((r) => r.kind === 'file-error').length, 0);
  assert.equal(recs.at(-1).kind, 'end');
});

test('[OZ-011] go-json: a package that fails with no failing test (build error) becomes a file-error', () => {
  const pkg = 'example.com/app/bad';
  const { recs } = convert([
    { Action: 'output', Package: pkg, Output: '# example.com/app/bad [example.com/app/bad.test]\n' },
    { Action: 'output', Package: pkg, Output: 'bad_test.go:3:16: undefined: testing\n' },
    { Action: 'fail', Package: pkg, Elapsed: 0 },
  ], { exit: 1 });
  const fe = recs.find((r) => r.kind === 'file-error');
  assert.equal(fe.file, pkg);
  assert.match(fe.error, /undefined: testing/);
});

test('[OZ-012] go: an unknown flag does not swallow the package after it (-- -fullpath ./store)', () => {
  assert.deepEqual(splitArgs(['-fullpath', './store']), { options: ['-fullpath'], packages: ['./store'] });
  assert.deepEqual(splitArgs(['-race', '-fullpath', './a', './b']), { options: ['-race', '-fullpath'], packages: ['./a', './b'] });
});

test('[OZ-012] go: value-taking flags take their separate value, -x=y and --x forms too', () => {
  const valued = ['tags', 'timeout', 'coverprofile', 'covermode', 'coverpkg', 'run', 'skip', 'bench', 'benchtime', 'count', 'cpu', 'parallel', 'p', 'ldflags', 'gcflags', 'asmflags', 'mod', 'modfile', 'o', 'exec', 'outputdir', 'cpuprofile', 'memprofile', 'blockprofile', 'mutexprofile', 'trace', 'vet', 'shuffle', 'pkgdir', 'toolexec', 'overlay', 'pgo', 'C'];
  for (const f of valued) {
    assert.deepEqual(splitArgs([`-${f}`, 'val', './pkg']), { options: [`-${f}`, 'val'], packages: ['./pkg'] }, f);
    assert.deepEqual(splitArgs([`--${f}`, 'val', './pkg']), { options: [`--${f}`, 'val'], packages: ['./pkg'] }, f);
    assert.deepEqual(splitArgs([`-${f}=val`, './pkg']), { options: [`-${f}=val`], packages: ['./pkg'] }, f);
  }
  assert.deepEqual(splitArgs(['-test.timeout', '30s', './p']), { options: ['-test.timeout', '30s'], packages: ['./p'] });
});

test('[OZ-012] go: a targeted/full run keeps the package list when an unknown flag precedes it', () => {
  const ctx = { cwd: '/x', extraArgs: ['-fullpath', './store'], meta: new Map() };
  const { args } = go.command(ctx, { ids: null, seed: null });
  assert.equal(args.at(-1), './store');
  assert.ok(args.includes('-fullpath'));
  assert.ok(!args.includes('./...'));
});
