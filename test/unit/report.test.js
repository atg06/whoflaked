import test from 'node:test';
import assert from 'node:assert/strict';
import { htmlDetect } from '../../src/report/html.js';
import { markdownDetect } from '../../src/report/markdown.js';
import { renderDetect } from '../../src/report/terminal.js';

const evil = '<img src=x onerror=alert(1)> | `tick`';
const report = {
  seed: 5, repeat: 2, shuffleSeeds: [1],
  runner: { name: 'jest', label: 'Jest', version: '30.0.0' },
  runs: [
    { index: 1, kind: 'baseline', seed: null, requested: null, ms: 1000 },
    { index: 2, kind: 'repeat', seed: null, requested: null, ms: 1000 },
    { index: 3, kind: 'shuffled', seed: 1, requested: null, ms: 1000 },
    { index: 4, kind: 'alone', seed: null, requested: 1, ms: 500 },
  ],
  totals: { tests: 2, stable: 1, victim: 1, brittle: 0, nondeterministic: 0, broken: 0, skipped: 0 },
  tests: [
    { id: `a.test.js > ${evil}`, category: 'victim', runs: 3, fails: 1, failRate: 1 / 3, ci: [0.06, 0.79], error: evil, evidence: 'passes on its own',
      outcomes: [{ run: 1, status: 'passed' }, { run: 2, status: 'passed' }, { run: 3, status: 'failed' }],
      investigation: { status: 'found', mode: 'victim', culprits: ['a.test.js > polluter'], candidates: [], confirmed: true, probes: 5 } },
    { id: 'a.test.js > fine', category: 'stable', runs: 3, fails: 0, outcomes: [] },
  ],
  fileErrors: [], duplicates: [],
};

test('[OZ-005] HTML report escapes test names and errors, loads nothing external', () => {
  const html = htmlDetect(report);
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!/<script|https?:\/\//i.test(html.replace(/<!DOCTYPE html>/, '')), 'no scripts or external URLs');
  assert.match(html, /polluter/);
});

test('[OZ-005] markdown report names the culprit and the run breakdown', () => {
  const md = markdownDetect(report);
  assert.match(md, /fails after:\*\* `a\.test\.js > polluter` ✅ confirmed/);
  assert.match(md, /3 full runs \(2 in order, 1 shuffled\)/);
  assert.ok(!md.includes('`tick`'), 'backticks inside code spans must not break them');
});

test('[OZ-005] terminal report without colours when not a TTY', () => {
  const text = renderDetect(report, { stream: { isTTY: false } });
  assert.ok(!text.includes('\u001b['));
  assert.match(text, /ORDER-DEPENDENT \(POLLUTED\)/);
  assert.match(text, /failed 1\/3 runs \(33%; 95% CI 6%–79%\)/);
});

test('[OZ-009] markdown: fence longer than any backtick run, no @mentions or HTML from evidence, errors, warnings, one line each', () => {
  const t = { id: 'a.test.js > victim', category: 'victim', error: 'boom @octocat\n<script>', evidence: 'ping @team <b>x</b>\nsecond line', runs: 3, fails: 1, failRate: 1 / 3, ci: [0.06, 0.79], outcomes: [], investigation: { status: 'found', mode: 'victim', culprits: ['a.test.js > p'], confirmed: true, leak: { status: 'measured', covers: [], changes: [], suggestion: { title: 'fix @me <i>', lang: 'python', code: "x = '''\n```\n````\n'''\n" } } } };
  const r = { ...report, tests: [t], totals: { tests: 1, stable: 0, victim: 1, brittle: 0, nondeterministic: 0, broken: 0, skipped: 0 }, warnings: ['warn @all <img src=x>\nnext'], fileErrors: [{ file: 'f.js', error: 'bad @user <a>\nline2 | x' }] };
  const md = markdownDetect(r);
  assert.ok(md.includes('    `````python'), md);
  assert.ok(md.split('\n').filter((l) => l === '    `````').length === 1, md);
  assert.ok(!/@(?!\u200b)\w/.test(md.replace(/`[^`\n]*`/g, '').replace(/ {4}`{5}python[\s\S]*?\n {4}`{5}\n/, '')), md);
  assert.ok(!/<(script|b|i|img|a)\b/.test(md.replace(/`[^`\n]*`/g, '')), md);
  assert.ok(md.includes('bad @\u200buser &lt;a&gt; line2 \\| x'));
});
