import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestFix } from '../../src/report/suggest.js';
import { renderDetect, renderBisect } from '../../src/report/terminal.js';
import { markdownDetect } from '../../src/report/markdown.js';
import { htmlDetect } from '../../src/report/html.js';

const cache = { kind: 'var', name: 'app_state.CACHE', before: '[]', after: "['item']" };
const locale = { kind: 'var', name: "app_state.SETTINGS['locale']", before: "'en'", after: "'tr'" };
const env = { kind: 'env', name: 'API_REGION', change: 'set' };
const file = { kind: 'file', change: 'created', name: '.db' };
const cwd = { kind: 'cwd', before: '/a', after: '/b' };
const base = { target: 'tests/t.py::test_b', culprit: 'tests/t.py::test_a' };

test('[OZ-010] pytest victim: one autouse fixture with the right undo for lists, dict keys, env, cwd and files', () => {
  const s = suggestFix({ runner: 'pytest', mode: 'victim', ...base, changes: [cache, locale, env, file, cwd] });
  assert.equal(s.lang, 'python');
  assert.match(s.title, /conftest\.py/);
  for (const part of ['@pytest.fixture(autouse=True)', 'yield', 'app_state.CACHE.clear()', "app_state.SETTINGS['locale'] = 'en'", 'import app_state', 'monkeypatch.setenv("API_REGION"', 'os.environ.update(saved)', 'os.chdir(here)', '(ROOT / ".db").unlink(missing_ok=True)']) {
    assert.ok(s.code.includes(part), `missing ${part}\n${s.code}`);
  }
});

test('[OZ-010] pytest victim: values that were cut short are not pasted as if complete; new dict keys are popped', () => {
  const s = suggestFix({ runner: 'pytest', mode: 'victim', ...base, changes: [
    { kind: 'var', name: 'm.BIG', before: '[1, 2, 3, 4, 5, 6, 7, 8, 9…', after: '…' },
    { kind: 'var', name: "m.D['k']", before: '<missing>', after: '1' },
  ] });
  assert.ok(s.code.includes('m.BIG.clear()  # also restore the original contents'));
  assert.ok(s.code.includes("m.D['k'].pop") === false && s.code.includes("m.D.pop('k', None)"));
});

test('[OZ-010] pytest victim with several culprits restores each variable to its ORIGINAL value', () => {
  const s = suggestFix({ runner: 'pytest', mode: 'victim', ...base, changes: [
    { kind: 'var', name: 'app_state.FLAGS', before: 'set()', after: "{'beta'}" },
    { kind: 'var', name: 'app_state.FLAGS', before: "{'beta'}", after: "{'beta', 'dark'}" },
  ] });
  assert.equal(s.code.match(/app_state\.FLAGS\./g).length, 1);
  assert.ok(s.code.includes('app_state.FLAGS.clear()'));
});

test('[OZ-010] pytest brittle: a fixture with monkeypatch that sets up what the culprit used to do, requested by the target', () => {
  const s = suggestFix({ runner: 'pytest', mode: 'brittle', ...base, changes: [locale, env] });
  assert.ok(s.code.includes("monkeypatch.setitem(app_state.SETTINGS, 'locale', 'tr')"));
  assert.ok(s.code.includes('monkeypatch.setenv("API_REGION"'));
  assert.ok(s.code.includes('def test_b(prepared_by_test_a)'));
  assert.match(s.title, /own setup/);
});

test('[OZ-010] Jest victim: afterEach that resets module exports, removes the file, restores env and cwd', () => {
  const s = suggestFix({ runner: 'jest', mode: 'victim', target: '__tests__/r.test.js > reads', culprit: '__tests__/w.test.js > writes', changes: [
    { kind: 'var', name: 'src.cache', before: '[]', after: "['item']" },
    { kind: 'var', name: 'src.settings.locale', before: "'en'", after: "'tr'" },
    file, env, cwd,
  ] });
  assert.equal(s.lang, 'javascript');
  assert.match(s.title, /__tests__\/w\.test\.js/);
  for (const part of ["const src = require('./src');", 'afterEach(() => {', 'src.cache.length = 0;', "src.settings.locale = 'en';", "fs.rmSync(\".db\", { force: true });", "const fs = require('node:fs');", 'process.env = { ...savedEnv };', 'process.chdir(startDir);']) {
    assert.ok(s.code.includes(part), `missing ${part}\n${s.code}`);
  }
});

test('[OZ-010] Vitest victim: ESM imports, vitest hooks, vi.stubEnv hint', () => {
  const s = suggestFix({ runner: 'vitest', mode: 'victim', target: 't.test.js > b', culprit: 't.test.js > a', changes: [file, env] });
  assert.ok(s.code.startsWith("import { afterEach } from 'vitest';"));
  assert.ok(s.code.includes("import fs from 'node:fs';"));
  assert.ok(s.code.includes('vi.stubEnv()'));
  assert.ok(!s.code.includes('require('));
});

test('[OZ-010] Jest/Vitest brittle: a beforeEach that does the setup', () => {
  const s = suggestFix({ runner: 'jest', mode: 'brittle', target: 't.test.js > b', culprit: 't.test.js > a', changes: [{ kind: 'var', name: 'src.settings.locale', before: "'en'", after: "'tr'" }] });
  assert.ok(s.code.includes('beforeEach(() => {'));
  assert.ok(s.code.includes("src.settings.locale = 'tr';"));
});

test('[OZ-010] nothing measured, unknown runner or hidden values: null, so the generic hint stays', () => {
  assert.equal(suggestFix({ runner: 'pytest', mode: 'victim', ...base, changes: [] }), null);
  assert.equal(suggestFix({ runner: 'pytest', mode: 'victim', ...base, changes: undefined }), null);
  assert.equal(suggestFix({ runner: 'go', mode: 'victim', ...base, changes: [cache] }), null);
  assert.equal(suggestFix({ runner: 'pytest', mode: 'brittle', ...base, changes: [{ kind: 'var', name: 'm.X', before: 'a', after: 'x…' }] }), null);
});

// ---- reports ----------------------------------------------------------------

const leak = {
  status: 'measured', mechanism: 'pytest-plugin', covers: ['module variables'], scope: 'test', run: 9,
  changes: [{ ...cache, test: base.culprit }, { ...file, test: base.culprit }, { ...env, test: base.culprit }],
  note: 'A note about limits.',
  suggestion: suggestFix({ runner: 'pytest', mode: 'victim', ...base, changes: [cache, file] }),
};
const mk = (withLeak) => ({
  seed: 5, repeat: 1, shuffleSeeds: [],
  runner: { name: 'pytest', label: 'pytest', version: '9.0.0' },
  runs: [{ index: 1, kind: 'baseline', seed: null, requested: null, ms: 1000 }],
  totals: { tests: 2, stable: 1, victim: 1, brittle: 0, nondeterministic: 0, broken: 0, skipped: 0 },
  tests: [
    { id: base.target, category: 'victim', runs: 1, fails: 1, failRate: 1, ci: [0.1, 1], outcomes: [{ run: 1, status: 'failed' }],
      investigation: { status: 'found', mode: 'victim', target: base.target, culprits: [base.culprit], candidates: [], confirmed: true, probes: 4, ...(withLeak ? { leak } : {}) } },
  ],
  fileErrors: [], duplicates: [],
});
const plain = (s) => s.replace(/\u001b\[[0-9;]*m/g, '');

test('[OZ-009] terminal shows "changed:" / "created file:" lines (env: name only); -v adds the copyable fix, otherwise not', () => {
  const quiet = plain(renderDetect(mk(true), { stream: { isTTY: false } }));
  assert.ok(quiet.includes("changed: app_state.CACHE  [] → ['item']"));
  assert.ok(quiet.includes('created file: .db'));
  assert.ok(quiet.includes('env set: API_REGION'));
  assert.ok(!quiet.includes('autouse'));
  const verbose = plain(renderDetect(mk(true), { stream: { isTTY: false }, verbose: true }));
  assert.ok(verbose.includes('A note about limits.'));
  assert.ok(verbose.includes('fix: Add to conftest.py'));
  assert.ok(verbose.includes('app_state.CACHE.clear()'));
  assert.ok(!verbose.includes('Make the culprit clean up after itself'), 'the concrete fix replaces the generic one');
});

test('[OZ-010] without a fingerprint the generic hint stays (-v)', () => {
  const out = plain(renderDetect(mk(false), { stream: { isTTY: false }, verbose: true }));
  assert.ok(out.includes('Make the culprit clean up after itself'));
  assert.ok(!out.includes('changed:'));
});

test('[OZ-009][OZ-010] markdown and HTML always show the leak lines and the fix; HTML escapes them', () => {
  const md = markdownDetect(mk(true));
  assert.ok(md.includes("`changed: app_state.CACHE  [] → ['item']`"));
  assert.ok(md.includes('```python'));
  assert.ok(md.includes('app_state.CACHE.clear()'));
  const evil = mk(true);
  evil.tests[0].investigation.leak = { ...leak, changes: [{ kind: 'file', change: 'created', name: '<img src=x onerror=alert(1)>', test: base.culprit }], suggestion: null };
  const html = htmlDetect(evil);
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('created file: &lt;img src=x'));
  const good = htmlDetect(mk(true));
  assert.ok(good.includes('class="leak"') && good.includes('app_state.CACHE.clear()'));
  assert.ok(!markdownDetect(mk(false)).includes('```python'));
});

test('[OZ-009] bisect output shows the leak and the fix', () => {
  const out = plain(renderBisect({ target: base.target, inSuite: 'failed', alone: 'passed', verdict: 'victim', investigation: mk(true).tests[0].investigation }, { stream: { isTTY: false } }));
  assert.ok(out.includes('created file: .db'));
  assert.ok(out.includes('fix: Add to conftest.py'));
});

test('[OZ-009] suggestions never contain a hidden or secret value: a comment replaces it', () => {
  const secret = [{ kind: 'var', name: 'app_state.DSN', before: 'https://abc123SENTRYKEY@sentry.io/1', after: 'x' }, { kind: 'var', name: "app_state.CONFIG['password']", before: "'hunter2pw'", after: "'z'" }, { kind: 'var', name: 'app_state.DB', before: "{'url': 'postgres://a:hunter2pw@h/d'}", after: '{}' }];
  for (const mode of ['victim', 'brittle']) {
    const p = suggestFix({ runner: 'pytest', mode, ...base, changes: mode === 'victim' ? secret : secret.map((c) => ({ ...c, after: c.before })) });
    const j = suggestFix({ runner: 'jest', mode, target: 't.test.js > b', culprit: 't.test.js > a', changes: (mode === 'victim' ? secret : secret.map((c) => ({ ...c, after: c.before }))).map((c) => ({ ...c, name: c.name.replace('app_state', 'src/app') })) });
    for (const s of [p, j]) {
      assert.ok(s, mode);
      assert.ok(!/hunter2pw|SENTRYKEY/.test(s.code), s.code);
      assert.ok(s.code.includes('hidden (sensitive)'), s.code);
    }
  }
});
