import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildEntry, appendHistory, readHistory, parseHistory, trends, gitCommit, compareBaseline, loadBaseline } from '../../src/core/history.js';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { renderHistory } from '../../src/report/history.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wf-hist-'));
const rep = (tests) => ({
  seed: 7, runner: { name: 'pytest', version: '9' },
  totals: { tests: tests.length, stable: 0, victim: 0, brittle: 0, nondeterministic: 0, broken: 0, skipped: 0 },
  tests: tests.map(([id, category, fails = 0, runs = 8]) => ({ id, category, fails, runs })),
});

test('[OZ-012] buildEntry keeps only flaky tests with id, category, fails, runs', () => {
  const e = buildEntry(rep([['a', 'victim', 3], ['b', 'stable'], ['c', 'broken', 8]]), { commit: 'abc1234', version: '1.0.0' });
  assert.deepEqual(e.flaky, [{ id: 'a', category: 'victim', fails: 3, runs: 8 }]);
  assert.equal(e.commit, 'abc1234');
  assert.equal(e.seed, 7);
  assert.deepEqual(e.runner, { name: 'pytest', version: '9' });
});

test('[OZ-012] appendHistory keeps at most 200 records and survives damaged lines', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'history.jsonl'), 'not json\n');
  // Trimming only happens once the file passes the threshold (400 lines; the damaged line counts): the 400th record trims to 200.
  for (let i = 0; i < 400; i++) appendHistory(dir, { at: `t${i}`, flaky: [] });
  const all = readHistory(dir);
  assert.equal(all.length, 200);
  assert.equal(all[0].at, 't200');
  assert.equal(all.at(-1).at, 't399');
  assert.equal(fs.readFileSync(path.join(dir, 'history.jsonl'), 'utf8').trim().split('\n').length, 200);
});

test('[OZ-012] parseHistory skips junk; trends count sightings, first and last', () => {
  assert.deepEqual(parseHistory('{"x":1}\n\nfoo\n'), []);
  const recs = [
    { at: '2026-01-01T00:00:00Z', flaky: [{ id: 'a', category: 'nondeterministic' }, { id: 'b', category: 'victim' }] },
    { at: '2026-01-02T00:00:00Z', flaky: [{ id: 'a', category: 'victim' }] },
    { at: '2026-01-03T00:00:00Z', flaky: [] },
  ];
  const t = trends(recs);
  assert.equal(t[0].id, 'a');
  assert.deepEqual([t[0].seen, t[0].of, t[0].category, t[0].first, t[0].last], [2, 3, 'victim', recs[0].at, recs[1].at]);
  assert.equal(t[1].seen, 1);
  const text = renderHistory(recs, { stream: { isTTY: false } });
  assert.match(text, /seen in 2 of 3 runs/);
});

test('[OZ-012] gitCommit is null outside a repository and never throws', () => {
  assert.equal(gitCommit(tmp()), null);
  assert.equal(gitCommit('/definitely/not/here'), null);
});

test('[OZ-012] compareBaseline: new, fixed, and isNew on tests', () => {
  const base = rep([['kept', 'victim'], ['gone-stable', 'nondeterministic'], ['was-stable', 'stable'], ['was-broken', 'broken']]);
  const now = rep([['kept', 'victim'], ['gone-stable', 'stable'], ['was-stable', 'nondeterministic'], ['was-broken', 'victim'], ['brand-new', 'brittle']]);
  const cmp = compareBaseline(now, base, 'b.json');
  assert.deepEqual(cmp.new.map((t) => t.id).sort(), ['brand-new', 'was-broken', 'was-stable']);
  assert.deepEqual(cmp.fixed.map((t) => t.id), ['gone-stable']);
  assert.equal(now.tests.find((t) => t.id === 'kept').isNew, false);
  assert.equal(now.tests.find((t) => t.id === 'was-stable').isNew, true);
});

test('[OZ-012] loadBaseline rejects missing and foreign files', () => {
  const dir = tmp();
  assert.throws(() => loadBaseline(path.join(dir, 'x.json')), /no such file/);
  fs.writeFileSync(path.join(dir, 'y.json'), '{"a":1}');
  assert.throws(() => loadBaseline(path.join(dir, 'y.json')), /not a whoflaked/);
});

test('[OZ-012] appendHistory: below the trim threshold nothing is rewritten, records only get appended', () => {
  const dir = tmp();
  for (let i = 0; i < 250; i++) appendHistory(dir, { at: `t${i}`, flaky: [] });
  assert.equal(readHistory(dir).length, 250);
  assert.deepEqual(fs.readdirSync(dir), ['history.jsonl']);
});

test('[OZ-012] appendHistory: a failed trim removes its .tmp file and loses no record', () => {
  const dir = tmp();
  for (let i = 0; i < 6; i++) appendHistory(dir, { at: `t${i}`, flaky: [] }, 3, 5);
  const realRename = fs.renameSync;
  fs.renameSync = () => { throw Object.assign(new Error('boom'), { code: 'EXDEV' }); };
  try {
    appendHistory(dir, { at: 't6', flaky: [] }, 3, 5);
  } finally {
    fs.renameSync = realRename;
  }
  assert.deepEqual(fs.readdirSync(dir), ['history.jsonl']);
  assert.equal(readHistory(dir).at(-1).at, 't6');
});

test('[OZ-012] appendHistory: 4 processes appending at once keep all 80 records (race.mjs scenario)', async () => {
  const dir = tmp();
  // A file URL keeps the child import valid on Windows (absolute C:\ paths are not importable).
  const hist = pathToFileURL(fileURLToPath(new URL('../../src/core/history.js', import.meta.url))).href;
  const code = `import {appendHistory} from ${JSON.stringify(hist)};
for(let i=0;i<20;i++) appendHistory(${JSON.stringify(dir)},{at:'x',flaky:[],totals:{},p:process.pid+':'+i});`;
  await Promise.all([1, 2, 3, 4].map(() => new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' });
    c.on('error', reject);
    c.on('close', (status) => (status === 0 ? resolve() : reject(new Error(`child exited ${status}`))));
  })));
  const all = readHistory(dir);
  assert.equal(all.length, 80);
  assert.equal(new Set(all.map((r) => r.p)).size, 80);
  assert.deepEqual(fs.readdirSync(dir), ['history.jsonl']);
});
