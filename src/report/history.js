import { palette } from '../util/color.js';
import { trends } from '../core/history.js';
import { SHORT } from './shared.js';

const day = (iso) => (iso || '').replace('T', ' ').slice(0, 16);
const short = (s, n) => (s && s.length > n ? s.slice(0, n - 1) + '…' : s || '');

export function historyJson(records, limit) {
  const shown = records.slice(-limit);
  return { runs: shown, trends: trends(records), total: records.length };
}

export function renderHistory(records, { stream = process.stdout, limit = 10 } = {}) {
  const c = palette(stream);
  if (!records.length) return `\nNo history yet. Every whoflaked run that saves reports adds a line to history.jsonl in the report folder.\n\n`;
  const out = [''];
  out.push(`${c.bold('whoflaked history')} ${c.dim(`· last ${Math.min(limit, records.length)} of ${records.length} runs`)}`);
  out.push('');
  out.push(c.dim(`  ${'when (UTC)'.padEnd(16)}  ${'commit'.padEnd(8)}  ${'runner'.padEnd(14)}  ${'seed'.padStart(10)}  ${'tests'.padStart(5)}  ${'flaky'.padStart(5)}  broken`));
  for (const r of records.slice(-limit)) {
    const t = r.totals || {};
    const flaky = (t.victim || 0) + (t.brittle || 0) + (t.nondeterministic || 0);
    const runner = `${r.runner?.name ?? '?'} ${r.runner?.version ?? ''}`.trim();
    out.push(`  ${day(r.at).padEnd(16)}  ${(r.commit ? r.commit.slice(0, 7) : '-').padEnd(8)}  ${short(runner, 14).padEnd(14)}  ${String(r.seed ?? '-').padStart(10)}  ${String(t.tests ?? 0).padStart(5)}  ${(flaky ? c.red : c.green)(String(flaky).padStart(5))}  ${t.broken || 0}`);
  }
  const tr = trends(records);
  out.push('');
  if (!tr.length) {
    out.push(c.green('No flaky test in any recorded run.'));
  } else {
    out.push(c.bold('Flaky tests over time'));
    for (const t of tr) {
      out.push(`  ${t.id}`);
      out.push(c.dim(`    seen in ${t.seen} of ${t.of} runs · last: ${SHORT[t.category] || t.category} · first ${day(t.first)} · last ${day(t.last)}`));
    }
  }
  out.push('');
  return out.join('\n');
}
