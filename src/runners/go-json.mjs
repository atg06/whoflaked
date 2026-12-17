// Wrapper around `go test -json`: turns its event stream into whoflaked's JSON
// lines (one record per finished top-level test, in completion order).
//
//   node go-json.mjs <go-binary> test -json ...
//
// Output goes to the file named by WHOFLAKED_OUT. Sub-tests (t.Run) are not
// reported on their own: the top-level test already carries their verdict.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import readline from 'node:readline';

const [goBin, ...goArgs] = process.argv.slice(2);
const outFile = process.env.WHOFLAKED_OUT;
const records = [];
const emit = (rec) => { if (outFile) fs.appendFileSync(outFile, JSON.stringify(rec) + '\n'); records.push(rec); };

const tests = new Map(); // "pkg\0Test" -> { out: [], started }
const pkgs = new Map(); // pkg -> { out: [], tests: 0, failedTests: 0 }
const pkgOf = (p) => { let s = pkgs.get(p); if (!s) { s = { out: [], tests: 0, failedTests: 0 }; pkgs.set(p, s); } return s; };

const NOISE = /^\s*(=== (RUN|PAUSE|CONT|NAME)|--- (PASS|FAIL|SKIP)|PASS$|FAIL$|exit status|ok\s|FAIL\s)/;
function firstError(lines) {
  const text = lines.join('').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !NOISE.test(l));
  const hit = text.find((l) => /\.go:\d+/.test(l)) || text.find((l) => /^panic:/.test(l)) || text[0];
  return hit ? hit.slice(0, 300) : '';
}

function onEvent(ev) {
  if (!ev.Package) return;
  const pk = pkgOf(ev.Package);
  if (!ev.Test) {
    if (ev.Action === 'output') pk.out.push(ev.Output || '');
    else if (ev.Action === 'fail') finishPkg(ev.Package);
    return;
  }
  // A sub-test has no record of its own, but its output explains the parent's failure.
  const top = ev.Test.split('/')[0];
  const key = `${ev.Package}\0${top}`;
  if (top !== ev.Test) {
    if (ev.Action === 'output') (tests.get(key) || tests.set(key, { out: [] }).get(key)).out.push(ev.Output || '');
    return;
  }
  let t = tests.get(key);
  if (!t) { t = { out: [] }; tests.set(key, t); }
  if (ev.Action === 'output') { t.out.push(ev.Output || ''); return; }
  if (ev.Action !== 'pass' && ev.Action !== 'fail' && ev.Action !== 'skip') return;
  const status = ev.Action === 'pass' ? 'passed' : ev.Action === 'fail' ? 'failed' : 'skipped';
  pk.tests++;
  if (status === 'failed') pk.failedTests++;
  emit({
    kind: 'test', file: ev.Package, names: [ev.Test], status,
    duration: Math.round((ev.Elapsed || 0) * 1000 * 1000) / 1000,
    error: status === 'failed' ? firstError(t.out) || 'test failed' : null,
  });
  tests.delete(key);
}

const child = spawn(goBin, goArgs, { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
child.on('error', (err) => {
  emit({ kind: 'run-error', message: `could not start ${goBin}: ${err.message}` });
  emit({ kind: 'end', exitstatus: 127 });
  process.exitCode = 127;
});
const stray = [];
const rl = readline.createInterface({ input: child.stdout });
rl.on('line', (line) => {
  let ev;
  try { ev = JSON.parse(line); } catch { stray.push(line); return; }
  if (ev && typeof ev === 'object') { try { onEvent(ev); } catch { /* keep going */ } }
});
const done = new Set();
function finishPkg(name) {
  if (done.has(name)) return;
  done.add(name);
  const pk = pkgOf(name);
  // A package that failed without any failing test: build error, panic in
  // TestMain, vet failure...
  if (pk.failedTests === 0) emit({ kind: 'file-error', file: name, error: firstError(pk.out) || 'package failed' });
}
child.on('close', (code) => {
  if (stray.length && records.every((r) => r.kind !== 'test')) {
    const real = stray.filter((l) => l.trim());
    if (real.length) emit({ kind: 'file-error', file: '.', error: real.slice(0, 3).join(' | ').slice(0, 300) });
  }
  emit({ kind: 'end', exitstatus: code ?? 1 });
  process.exitCode = code ?? 1;
});
