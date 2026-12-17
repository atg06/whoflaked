import { palette } from '../util/color.js';
import { ORDER, SHORT, rate, culpritLine, fixHint, leakView, runsSummary } from './shared.js';

export function renderDetect(report, { stream = process.stdout, verbose = false } = {}) {
  const c = palette(stream);
  const out = [];
  const { full, targeted, seconds, breakdown } = runsSummary(report);
  out.push('');
  out.push(`${c.bold('whoflaked')} ${c.dim('·')} ${report.runner.label} ${report.runner.version} ${c.dim('·')} ${full} full runs (${breakdown})${targeted ? ` + ${targeted} targeted` : ''} ${c.dim('·')} ${seconds.toFixed(1)} s`);
  out.push('');

  const icon = { victim: c.red('✗'), brittle: c.red('✗'), nondeterministic: c.yellow('~'), broken: c.magenta('■') };
  const tag = { victim: c.red, brittle: c.red, nondeterministic: c.yellow, broken: c.magenta };
  let shown = 0;
  for (const cat of ORDER) {
    for (const t of report.tests.filter((x) => x.category === cat)) {
      shown++;
      out.push(`${icon[cat]} ${tag[cat](c.bold(SHORT[cat].toUpperCase()))}  ${t.id}`);
      const cl = culpritLine(t);
      if (cl && cl.label) {
        cl.ids.forEach((id, i) => {
          const lead = i === 0 ? `${cl.label}: ` : ' '.repeat(cl.label.length + 2);
          const tick = cl.confirmed && i === cl.ids.length - 1 ? c.green('  ✓ confirmed') : '';
          out.push(`    ${lead}${c.bold(id)}${tick}`);
        });
      }
      if (cl && cl.note) out.push(`    ${c.dim(cl.note)}`);
      const lv = leakView(t);
      if (lv) for (const l of lv.lines) out.push(`    ${c.cyan(l)}`);
      if (lv && verbose && lv.note) out.push(`    ${c.dim(lv.note)}`);
      if (t.evidence) out.push(`    ${c.dim(t.evidence)}`);
      if (t.error) out.push(`    ${c.gray('error:')} ${t.error}`);
      if (cat !== 'broken') out.push(`    ${c.gray(rate(t))}`);
      const hint = fixHint(t);
      if (lv && lv.suggestion && verbose) {
        out.push(`    ${c.cyan('fix:')} ${lv.suggestion.title}`);
        for (const l of lv.suggestion.code.trimEnd().split('\n')) out.push(`      ${c.dim('│')} ${l}`);
      } else if (hint && verbose) out.push(`    ${c.cyan('fix:')} ${hint}`);
      out.push('');
    }
  }
  if (!shown) out.push(`${c.green('✓')} No flaky tests found in ${full} runs.`, '');

  for (const e of report.fileErrors) out.push(`${c.yellow('!')} ${c.bold('could not run')} ${e.file || ''}: ${e.error}`);
  if (report.duplicates.length) out.push(`${c.yellow('!')} ${report.duplicates.length} test name(s) appear twice in one file; whoflaked tracks only the first: ${report.duplicates.slice(0, 3).join(', ')}`);
  for (const w of report.warnings || []) out.push(`${c.yellow('!')} ${w}`);
  if (report.fileErrors.length || report.duplicates.length || (report.warnings || []).length) out.push('');

  const tt = report.totals;
  const parts = [
    `${tt.tests} tests`,
    c.green(`${tt.stable} stable`),
    (tt.victim + tt.brittle) ? c.red(`${tt.victim + tt.brittle} order-dependent`) : `0 order-dependent`,
    tt.nondeterministic ? c.yellow(`${tt.nondeterministic} non-deterministic`) : '0 non-deterministic',
    tt.broken ? c.magenta(`${tt.broken} always failing`) : null,
    tt.skipped ? c.dim(`${tt.skipped} skipped`) : null,
  ].filter(Boolean);
  out.push(parts.join(c.dim(' · ')));
  out.push(c.dim(`Reproduce these runs: whoflaked --seed ${report.seed}`));
  return out.join('\n') + '\n';
}

export function renderBisect(res, { stream = process.stdout } = {}) {
  const c = palette(stream);
  const out = ['', `${c.bold('whoflaked bisect')} ${c.dim('·')} ${res.target}`, ''];
  out.push(`  in the full suite: ${fmt(c, res.inSuite)}    on its own: ${fmt(c, res.alone)}`);
  if (res.error) out.push(`  ${c.gray('error:')} ${res.error}`);
  out.push('');
  const verdicts = {
    victim: c.red(c.bold('ORDER-DEPENDENT')) + ' — another test leaves state behind that breaks it',
    brittle: c.red(c.bold('ORDER-DEPENDENT')) + ' — it relies on another test having run first',
    nondeterministic: c.yellow(c.bold('NON-DETERMINISTIC')) + ' — not caused by test order',
    broken: c.magenta(c.bold('ALWAYS FAILING')) + ' — not caused by test order',
    stable: c.green(c.bold('STABLE')),
    skipped: c.dim('SKIPPED'),
    inconclusive: c.yellow('INCONCLUSIVE'),
  };
  out.push(`  ${verdicts[res.verdict] || res.verdict}`);
  const inv = res.investigation;
  if (inv) {
    const cl = culpritLine({ investigation: inv, category: res.verdict });
    if (cl && cl.label) {
      cl.ids.forEach((id, i) => {
        const lead = i === 0 ? `${cl.label}: ` : ' '.repeat(cl.label.length + 2);
        const tick = cl.confirmed && i === cl.ids.length - 1 ? c.green('  ✓ confirmed') : '';
        out.push(`  ${lead}${c.bold(id)}${tick}`);
      });
    }
    if (cl && cl.note) out.push(`  ${c.dim(cl.note)}`);
    const lv = leakView({ investigation: inv });
    if (lv) for (const l of lv.lines) out.push(`  ${c.cyan(l)}`);
    const hint = fixHint({ category: res.verdict });
    if (lv && lv.suggestion) {
      out.push(`  ${c.cyan('fix:')} ${lv.suggestion.title}`);
      for (const l of lv.suggestion.code.trimEnd().split('\n')) out.push(`    ${c.dim('│')} ${l}`);
    } else if (hint) out.push(`  ${c.cyan('fix:')} ${hint}`);
    out.push(c.dim(`  ${inv.probes} targeted runs`));
  } else if (res.note) {
    out.push(`  ${c.dim(res.note)}`);
  }
  out.push('');
  return out.join('\n') + '\n';
}

function fmt(c, s) {
  if (s === 'passed') return c.green('passed');
  if (s === 'failed') return c.red('failed');
  return c.dim(s);
}
