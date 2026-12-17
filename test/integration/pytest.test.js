import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyFixture, hasPytest, whoflaked, byId } from '../helpers/fixture.js';

const skip = hasPytest() ? false : 'pytest is not installed';

test('[OZ-004] pytest: detect, including a polluter in another module and a two-test combination', { skip }, () => {
  const dir = copyFixture('pytest-app');
  const r = whoflaked(dir, ['--seed', '42', '--json', '-q']);
  assert.equal(r.code, 1, r.stderr);
  const t = byId(r.json);
  assert.deepEqual(t.get('tests/test_other_module.py::test_cache_clean_in_other_module').investigation.culprits, ['tests/test_state.py::test_stores_item']);
  const combo = t.get('tests/test_combo.py::test_default_theme_is_light');
  assert.equal(combo.investigation.status, 'combination');
  assert.deepEqual([...combo.investigation.culprits].sort(), [
    'tests/test_combo.py::TestFeatureFlags::test_enables_beta',
    'tests/test_combo.py::TestFeatureFlags::test_enables_dark_mode',
  ]);
  assert.equal(t.get('tests/test_state.py::test_formats_with_active_locale').category, 'brittle');
  assert.equal(t.get('tests/test_math.py::test_slow_service').category, 'nondeterministic');
  assert.equal(t.get('tests/test_math.py::test_divides_bug').category, 'broken');
  assert.equal(t.get('tests/test_math.py::test_param[1]').category, 'stable');
});

test('[OZ-004] pytest: works from a sub-folder of the project (node ids relative to rootdir)', { skip }, () => {
  const dir = copyFixture('pytest-app');
  fs.writeFileSync(path.join(dir, 'pytest.ini'), '[pytest]\n');
  const r = whoflaked(path.join(dir, 'tests'), ['bisect', 'test_cache_starts_empty', '--runner', 'pytest', '--seed', '1', '-q']);
  assert.equal(r.code, 1, r.stderr + r.stdout);
  assert.match(r.stdout, /fails after: tests\/test_state\.py::test_stores_item/);
});

test('[OZ-004] pytest: a clean suite exits 0', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-clean-'));
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'tests', 'test_ok.py'), 'def test_a():\n    assert True\n\ndef test_b():\n    assert 1\n');
  const r = whoflaked(dir, ['--seed', '5', '--repeat', '2', '--shuffles', '2', '-q']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /No flaky tests found/);
});

test('[OZ-004] pytest: collection errors surface in the report', { skip }, () => {
  const dir = copyFixture('pytest-app');
  fs.writeFileSync(path.join(dir, 'tests', 'test_broken_import.py'), 'import does_not_exist\n\ndef test_x():\n    pass\n');
  const r = whoflaked(dir, ['--seed', '5', '--repeat', '1', '--shuffles', '0', '--no-investigate', '--json', '-q', '--', 'tests/test_math.py', 'tests/test_broken_import.py']);
  assert.ok(r.json, r.stderr);
  assert.ok(r.json.fileErrors.some((e) => e.file.includes('test_broken_import')), JSON.stringify(r.json.fileErrors));
});

test('[OZ-008] pytest: -p <plugin> after -- survives targeted runs', { skip }, () => {
  const dir = copyFixture('pytest-plugin-app');
  const r = whoflaked(dir, ['--runner', 'pytest', '--seed', '7', '--json', '-q', '--', '-p', 'myplug']);
  const t = byId(r.json);
  const f = 'tests/test_plug.py::';
  assert.equal(t.get(f + 'test_cache_is_empty_on_boot').category, 'victim', r.stdout);
  assert.deepEqual(t.get(f + 'test_cache_is_empty_on_boot').investigation.culprits, [f + 'test_fills_cache']);
});

const leakOf = (j, id) => byId(j).get(id).investigation.leak;
const changeOf = (leak, name) => leak.changes.find((c) => c.name === name || (c.name && c.name.startsWith(name)));

test('[OZ-009] pytest: the fingerprint names app_state.CACHE (test_stores_item) and app_state.SETTINGS (test_switches_locale)', { skip }, () => {
  const dir = copyFixture('pytest-app');
  const r = whoflaked(dir, ['--seed', '42', '--json', '-q']);
  const f = 'tests/test_state.py::';
  const cache = leakOf(r.json, f + 'test_cache_starts_empty');
  assert.equal(cache.status, 'measured');
  assert.equal(cache.mechanism, 'pytest-plugin');
  assert.deepEqual(changeOf(cache, 'app_state.CACHE'), { kind: 'var', name: 'app_state.CACHE', before: '[]', after: "['item']", test: f + 'test_stores_item' });
  const locale = leakOf(r.json, f + 'test_formats_with_active_locale');
  const sc = changeOf(locale, 'app_state.SETTINGS');
  assert.equal(sc.test, f + 'test_switches_locale');
  assert.equal(sc.name, "app_state.SETTINGS['locale']");
  assert.deepEqual([sc.before, sc.after], ["'en'", "'tr'"]);
  // The module object reachable from test modules and conftest is reported once, under its owner.
  assert.ok(!cache.changes.some((c) => /test_state|conftest/.test(c.name)));
  // [OZ-010] the fix is concrete and copyable.
  assert.ok(cache.suggestion.code.includes('app_state.CACHE.clear()'));
  assert.ok(locale.suggestion.code.includes("monkeypatch.setitem(app_state.SETTINGS, 'locale', 'tr')"));
  // One extra run per distinct culprit set, not per victim.
  const fpRuns = r.json.runs.filter((x) => x.kind.startsWith('leak fingerprint'));
  const culpritSets = new Set(r.json.tests.filter((t) => t.investigation && t.investigation.leak).map((t) => t.investigation.culprits.join('|')));
  assert.equal(fpRuns.length, culpritSets.size);
});

test('[OZ-009][OZ-010] pytest: terminal shows "changed:" lines, -v the fix; markdown and HTML always; --no-fingerprint turns it off', { skip }, () => {
  const dir = copyFixture('pytest-app');
  const r = whoflaked(dir, ['--seed', '42', '-v', '-q', '--html']);
  assert.match(r.stdout, /changed: app_state\.CACHE {2}\[\] → \['item'\]/);
  assert.match(r.stdout, /changed: app_state\.SETTINGS\['locale'\] {2}'en' → 'tr'/);
  assert.match(r.stdout, /fix: Add to conftest\.py/);
  assert.match(r.stdout, /app_state\.CACHE\.clear\(\)/);
  const md = fs.readFileSync(path.join(dir, '.whoflaked', 'report.md'), 'utf8');
  assert.match(md, /changed: app_state\.CACHE/);
  assert.match(md, /```python/);
  assert.match(fs.readFileSync(path.join(dir, '.whoflaked', 'report.html'), 'utf8'), /class="leak"/);
  const quiet = whoflaked(dir, ['--seed', '42', '-q']);
  assert.match(quiet.stdout, /changed: app_state\.CACHE/);
  assert.doesNotMatch(quiet.stdout, /autouse/);
  const off = whoflaked(dir, ['--seed', '42', '--no-fingerprint', '--json', '-q']);
  assert.ok(off.json.tests.every((t) => !t.investigation || !t.investigation.leak));
  assert.ok(off.json.runs.every((x) => !x.kind.startsWith('leak fingerprint')));
});

test('[OZ-009] pytest: environment (names only), working directory and files are fingerprinted; the suggested fixture really fixes the pollution', { skip }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-pyleak-'));
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'tests', 'test_a_leaker.py'), [
    'import os',
    'def test_leaks_things():',
    '    os.environ["WF_SECRET_REGION"] = "super-secret-value"',
    '    open("leftover.txt", "w").write("x")',
    '    os.chdir("tests")',
    '    assert True',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'tests', 'test_b_victim.py'), [
    'import os',
    'def test_clean_environment():',
    '    assert "WF_SECRET_REGION" not in os.environ',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'pytest.ini'), '[pytest]\n');
  const r = whoflaked(dir, ['--seed', '9', '--json', '-q']);
  const id = 'tests/test_b_victim.py::test_clean_environment';
  const leak = leakOf(r.json, id);
  assert.equal(leak.status, 'measured', JSON.stringify(r.json.tests.map((t) => [t.id, t.category])));
  assert.deepEqual(leak.changes.filter((c) => c.kind === 'env'), [{ kind: 'env', name: 'WF_SECRET_REGION', change: 'set', test: 'tests/test_a_leaker.py::test_leaks_things' }]);
  assert.ok(!JSON.stringify(leak).includes('super-secret-value'), 'env values must never reach the fingerprint');
  assert.ok(leak.changes.some((c) => c.kind === 'cwd' && c.after.endsWith('tests')));
  assert.ok(leak.changes.some((c) => c.kind === 'file' && c.name === 'leftover.txt'));
  // Apply the suggestion: the order problem disappears.
  const fixture = leak.suggestion.code;
  assert.ok(fixture.includes('os.environ.update(saved)'));
  fs.writeFileSync(path.join(dir, 'conftest.py'), fixture);
  fs.rmSync(path.join(dir, 'leftover.txt'), { force: true });
  const after = whoflaked(dir, ['--seed', '9', '--json', '-q']);
  assert.equal(byId(after.json).get(id).category, 'stable', JSON.stringify(after.json.tests.map((t) => [t.id, t.category])));
});
