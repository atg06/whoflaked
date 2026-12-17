import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { copyFixture, hasPytest, whoflaked } from '../helpers/fixture.js';

const skip = hasPytest() ? false : 'pytest is not installed';
const FLAGS = ['--runner', 'pytest', '--seed', '42', '--repeat', '2', '--shuffles', '3', '--no-investigate', '-q'];

function py(code, ...args) {
  for (const exe of ['python3', 'python']) {
    const r = spawnSync(exe, ['-I', '-c', code, ...args], { encoding: 'utf8' });
    if (!r.error) return r;
  }
  throw new Error('no python');
}

test('[OZ-012] history.jsonl grows per run, `history` shows trends, --baseline + --fail-on new', { skip }, () => {
  const dir = copyFixture('pytest-app');
  const a = whoflaked(dir, [...FLAGS, '--json']);
  assert.equal(a.code, 1, a.stderr);
  const b = whoflaked(dir, FLAGS);
  assert.equal(b.code, 1, b.stderr);

  const lines = fs.readFileSync(path.join(dir, '.whoflaked', 'history.jsonl'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  const rec = JSON.parse(lines[1]);
  assert.equal(rec.seed, 42);
  assert.equal(rec.runner.name, 'pytest');
  assert.equal(rec.commit, null);
  assert.ok(rec.flaky.length > 0 && rec.flaky.every((f) => f.id && f.category && 'fails' in f && 'runs' in f));

  const h = whoflaked(dir, ['history']);
  assert.equal(h.code, 0, h.stderr);
  assert.match(h.stdout, /of 2 runs/);
  assert.match(h.stdout, /seen in 2 of 2 runs/);
  const hj = whoflaked(dir, ['history', '--json', '--limit', '1']);
  const parsed = JSON.parse(hj.stdout);
  assert.equal(parsed.runs.length, 1);
  assert.equal(parsed.total, 2);

  // Baseline: same suite -> nothing new -> exit 0 with --fail-on new.
  const reportFile = path.join(dir, '.whoflaked', 'report.json');
  const same = whoflaked(dir, [...FLAGS, '--baseline', reportFile, '--fail-on', 'new', '--json']);
  assert.equal(same.code, 0, same.stderr);
  assert.deepEqual(same.json.baseline.new, []);

  // Make one flaky test look stable in the baseline -> it is new -> exit 1.
  const base = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
  const victim = base.tests.find((t) => t.category === 'victim' || t.category === 'nondeterministic');
  victim.category = 'stable';
  const edited = path.join(dir, 'baseline.json');
  fs.writeFileSync(edited, JSON.stringify(base));
  const junit = path.join(dir, 'out', 'junit.xml');
  const n = whoflaked(dir, [...FLAGS, '--baseline', edited, '--fail-on', 'new', '--junit', junit, '--json']);
  assert.equal(n.code, 1, n.stderr);
  assert.deepEqual(n.json.baseline.new.map((t) => t.id), [victim.id]);
  assert.equal(n.json.tests.find((t) => t.id === victim.id).isNew, true);
  assert.match(fs.readFileSync(path.join(dir, '.whoflaked', 'report.md'), 'utf8'), /New since baseline:\*\* `/);
  const txt = whoflaked(dir, [...FLAGS, '--baseline', edited, '--fail-on', 'none']);
  assert.match(txt.stdout, /New since baseline: /);

  // JUnit parses with Python's xml.etree.
  const r = py(
    'import sys, xml.etree.ElementTree as ET\n' +
    'root = ET.parse(sys.argv[1]).getroot()\n' +
    'cases = root.findall(".//testcase")\n' +
    'flaky = [c for c in cases if c.find("flakyFailure") is not None]\n' +
    'props = {p.get("name") for c in flaky for p in c.findall("properties/property")}\n' +
    'print(len(cases), len(flaky), "category" in props)\n',
    junit,
  );
  assert.equal(r.status, 0, r.stderr);
  const [total, flakyN, hasCat] = r.stdout.trim().split(' ');
  assert.ok(Number(total) > 3 && Number(flakyN) >= 1);
  assert.equal(hasCat, 'True');
});
