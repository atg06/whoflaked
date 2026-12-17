import { culpritLine } from './shared.js';

/** Escape for XML 1.0 text and attributes; drops characters XML cannot carry. */
export function xml(s) {
  return String(s ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
    .replace(/\t/g, '&#9;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;');
}

function split(id, fallback) {
  const i = id.lastIndexOf('::');
  if (i > 0) return [id.slice(0, i), id.slice(i + 2)];
  const j = id.lastIndexOf(' > ');
  if (j > 0) return [id.slice(0, j), id.slice(j + 3)];
  return [fallback, id];
}

const FLAKY = new Set(['victim', 'brittle', 'nondeterministic']);

/**
 * JUnit XML. Flaky tests are <flakyFailure> (Surefire style: counted as passed, flagged);
 * always-failing tests are <failure>; files that could not run are <error>.
 * Category, fail counts and culprits are <properties> of the testcase.
 */
export function junitDetect(report) {
  const suite = report.runner?.name || 'whoflaked';
  const tt = report.totals;
  const flaky = report.tests.filter((t) => FLAKY.has(t.category)).length;
  const errors = report.fileErrors?.length || 0;
  const cases = [];
  for (const t of report.tests) {
    const [cls, name] = split(t.id, suite);
    const props = [['category', t.category]];
    if (t.runs) { props.push(['fails', t.fails], ['runs', t.runs]); }
    const cl = culpritLine(t);
    if (cl && cl.ids.length) { props.push(['culprits', cl.ids.join(', ')], ['culprits_confirmed', Boolean(cl.confirmed)]); }
    if (t.isNew !== undefined) props.push(['new_since_baseline', Boolean(t.isNew)]);
    let body = '';
    if (FLAKY.has(t.category)) {
      const msg = `${t.category}: failed ${t.fails}/${t.runs} runs${cl && cl.ids.length ? `; ${cl.label}: ${cl.ids.join(', ')}` : ''}`;
      body = `<flakyFailure message="${xml(msg)}" type="${xml(t.category)}">${xml(t.error || t.evidence || msg)}</flakyFailure>`;
    } else if (t.category === 'broken') {
      body = `<failure message="${xml(t.error || 'always failing')}" type="broken">${xml(t.error || t.evidence || '')}</failure>`;
    } else if (t.category === 'skipped') {
      body = '<skipped/>';
    }
    cases.push(`    <testcase classname="${xml(cls)}" name="${xml(name)}">\n      <properties>\n${props.map(([k, v]) => `        <property name="${xml(k)}" value="${xml(v)}"/>`).join('\n')}\n      </properties>${body ? `\n      ${body}` : ''}\n    </testcase>`);
  }
  for (const e of report.fileErrors || []) {
    cases.push(`    <testcase classname="${xml(suite)}" name="${xml(e.file || 'unknown file')}">\n      <error message="${xml(e.error)}" type="fileError">${xml(e.error)}</error>\n    </testcase>`);
  }
  const total = report.tests.length + errors;
  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="whoflaked" tests="${total}" failures="${tt.broken}" errors="${errors}" skipped="${tt.skipped}">
  <testsuite name="${xml(suite)}" tests="${total}" failures="${tt.broken}" errors="${errors}" skipped="${tt.skipped}" flaky="${flaky}" timestamp="${xml(report.generatedAt || new Date().toISOString())}">
${cases.join('\n')}
  </testsuite>
</testsuites>
`;
}
