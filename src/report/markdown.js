import { ORDER, TITLES, rate, culpritLine, fixHint, leakView, runsSummary } from './shared.js';

const oneLine = (s) => String(s ?? '').replace(/\s*[\r\n\u2028\u2029]+\s*/g, ' ');
// Free text from tests and tools: no @mentions, no HTML, one line.
const md = (s) => oneLine(s).replace(/@/g, '@\u200b').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const code = (s) => '`' + oneLine(s).replace(/`/g, 'ˋ') + '`';
const cell = (s) => md(s).replace(/\|/g, '\\|');
/** A code fence longer than any backtick run inside `text`. */
const fenceFor = (text) => '`'.repeat(Math.max(3, ...(String(text).match(/`+/g) || []).map((r) => r.length + 1)));

export function markdownDetect(report) {
  const { full, targeted, seconds, breakdown } = runsSummary(report);
  const tt = report.totals;
  const flaky = tt.victim + tt.brittle + tt.nondeterministic;
  const lines = [];
  lines.push(`## whoflaked report`);
  lines.push('');
  lines.push(flaky
    ? `**${flaky} flaky test${flaky === 1 ? '' : 's'}** found in ${tt.tests} tests (${report.runner.label} ${report.runner.version}).`
    : `**No flaky tests** found in ${tt.tests} tests (${report.runner.label} ${report.runner.version}).`);
  lines.push('');
  lines.push(`| stable | order-dependent | non-deterministic | always failing | skipped |`);
  lines.push(`|---:|---:|---:|---:|---:|`);
  lines.push(`| ${tt.stable} | ${tt.victim + tt.brittle} | ${tt.nondeterministic} | ${tt.broken} | ${tt.skipped} |`);
  lines.push('');
  for (const cat of ORDER) {
    const items = report.tests.filter((t) => t.category === cat);
    if (!items.length) continue;
    lines.push(`### ${TITLES[cat]} (${items.length})`);
    lines.push('');
    for (const t of items) {
      lines.push(`- ${code(t.id)}`);
      const cl = culpritLine(t);
      if (cl && cl.label) lines.push(`  - **${cl.label}:** ${cl.ids.map(code).join(', ')}${cl.confirmed ? ' ✅ confirmed' : ''}`);
      if (cl && cl.note) lines.push(`  - ${md(cl.note)}`);
      const lv = leakView(t);
      if (lv) for (const l of lv.lines) lines.push(`  - ${code(l)}`);
      if (lv && lv.note) lines.push(`  - ${md(lv.note)}`);
      if (t.evidence) lines.push(`  - ${md(t.evidence)}`);
      if (t.error) lines.push(`  - error: ${code(t.error)}`);
      if (cat !== 'broken') lines.push(`  - ${rate(t)}`);
      const hint = fixHint(t);
      if (lv && lv.suggestion) {
        const fence = fenceFor(lv.suggestion.code);
        lines.push(`  - fix: ${md(lv.suggestion.title)}`, '', `    ${fence}${String(lv.suggestion.lang).replace(/[^\w+-]/g, '')}`);
        for (const l of lv.suggestion.code.trimEnd().split('\n')) lines.push(l ? `    ${l}` : '');
        lines.push(`    ${fence}`, '');
      } else if (hint) lines.push(`  - fix: ${md(hint)}`);
    }
    lines.push('');
  }
  for (const w of report.warnings || []) lines.push(`> ⚠️ ${md(w)}`, '');
  if (report.fileErrors.length) {
    lines.push(`### Could not run`);
    lines.push('');
    for (const e of report.fileErrors) lines.push(`- ${code(e.file || '?')}: ${cell(e.error)}`);
    lines.push('');
  }
  lines.push(`<sub>${full} full runs (${breakdown})${targeted ? ` and ${targeted} targeted runs` : ''} in ${seconds.toFixed(1)} s. Reproduce with ${code(`whoflaked --seed ${report.seed}`)}. Fail rates are over the runs in which the test ran; the interval is a 95% Wilson interval, so a handful of runs gives a wide range.</sub>`);
  lines.push('');
  return lines.join('\n');
}
