import test from 'node:test';
import assert from 'node:assert/strict';
import { junitDetect, xml } from '../../src/report/junit.js';

test('[OZ-013] xml escapes markup, quotes and control characters', () => {
  assert.equal(xml(`a<b>&"c"'d'\u0001\n`), 'a&lt;b&gt;&amp;&quot;c&quot;&apos;d&apos;&#10;');
});

const report = {
  runner: { name: 'pytest' },
  generatedAt: '2026-01-01T00:00:00Z',
  totals: { tests: 4, stable: 1, victim: 1, brittle: 0, nondeterministic: 1, broken: 1, skipped: 0 },
  fileErrors: [{ file: 'tests/bad.py', error: 'ImportError: <x> & y' }],
  tests: [
    { id: 'tests/a.py::test_ok', category: 'stable', fails: 0, runs: 8 },
    { id: 'tests/a.py::test_v<1>', category: 'victim', fails: 3, runs: 8, error: 'assert "x" < 1',
      investigation: { status: 'found', mode: 'victim', culprits: ['tests/a.py::test_poll'], candidates: [], confirmed: true } },
    { id: 'tests/a.py::test_n', category: 'nondeterministic', fails: 2, runs: 8 },
    { id: 'tests/a.py::test_b', category: 'broken', fails: 8, runs: 8, error: 'boom' },
  ],
};

test('[OZ-013] junit: structure, flaky as flakyFailure with properties, broken as failure', () => {
  const x = junitDetect(report);
  assert.match(x, /^<\?xml version="1.0" encoding="UTF-8"\?>/);
  assert.match(x, /<testsuite name="pytest" tests="5" failures="1" errors="1" skipped="0" flaky="2"/);
  assert.match(x, /classname="tests\/a\.py" name="test_v&lt;1&gt;"/);
  assert.match(x, /<property name="category" value="victim"\/>/);
  assert.match(x, /<property name="culprits" value="tests\/a\.py::test_poll"\/>/);
  assert.match(x, /<flakyFailure [^>]*type="victim">assert &quot;x&quot; &lt; 1<\/flakyFailure>/);
  assert.match(x, /<failure message="boom" type="broken">/);
  assert.match(x, /<error message="ImportError: &lt;x&gt; &amp; y"/);
  assert.equal((x.match(/<testcase /g) || []).length, 5);
});
