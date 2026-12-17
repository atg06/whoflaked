// Turn a whoflaked report (the JSON the CLI prints) into the text and the
// structured result an MCP client gets. Pure functions: no I/O.
import { culpritLine, fixHint, leakView, TITLES } from '../report/shared.js';

const FLAKY = new Set(['victim', 'brittle', 'nondeterministic']);
const CATEGORY_NAME = { victim: 'order-dependent (polluted)', brittle: 'order-dependent (needs setup)', nondeterministic: 'non-deterministic', broken: 'always failing' };

/** One test of a detect report -> compact structured finding. */
export function finding(t) {
  const line = culpritLine(t);
  const lv = leakView(t);
  return {
    test: t.id,
    category: t.category,
    kind: CATEGORY_NAME[t.category] || t.category,
    failRate: t.runs ? { failed: t.fails, runs: t.runs } : null,
    culprits: line ? line.ids : [],
    culpritConfirmed: line ? !!line.confirmed : false,
    evidence: t.evidence || (line && line.note) || null,
    fingerprint: lv ? { status: lv.status, lines: lv.lines, note: lv.note } : null,
    suggestion: (lv && lv.suggestion) || null,
    hint: fixHint(t),
  };
}

export function detectResult(report) {
  const findings = report.tests.filter((t) => FLAKY.has(t.category) || t.category === 'broken').map(finding);
  const t = report.totals;
  return {
    runner: report.runner && report.runner.name,
    seed: report.seed,
    totals: t,
    flaky: t.victim + t.brittle + t.nondeterministic,
    findings,
    warnings: report.warnings || [],
    fileErrors: report.fileErrors || [],
  };
}

function findingLines(f) {
  const out = [`- ${f.test} — ${f.kind}${f.failRate ? ` (failed ${f.failRate.failed}/${f.failRate.runs} runs)` : ''}`];
  if (f.culprits.length) out.push(`  culprit${f.culprits.length > 1 ? 's' : ''}${f.culpritConfirmed ? '' : ' (unconfirmed)'}: ${f.culprits.join(', ')}`);
  if (f.evidence) out.push(`  why: ${f.evidence}`);
  if (f.fingerprint && f.fingerprint.lines && f.fingerprint.lines.length) out.push(`  leaked: ${f.fingerprint.lines.join('; ')}`);
  if (f.suggestion) out.push(`  fix: ${f.suggestion.title}`, ...String(f.suggestion.code || '').trimEnd().split('\n').map((l) => `    ${l}`));
  else if (f.hint) out.push(`  fix: ${f.hint}`);
  return out;
}

export function detectText(res) {
  const t = res.totals;
  const head = `whoflaked (${res.runner}, seed ${res.seed}): ${t.tests} tests, ${res.flaky} flaky` +
    ` (${t.victim} polluted, ${t.brittle} need setup, ${t.nondeterministic} non-deterministic), ${t.broken} always failing.`;
  if (!res.findings.length) return `${head}\nNo flaky tests found.${res.fileErrors.length ? `\n${res.fileErrors.length} file(s) could not be loaded.` : ''}`;
  const lines = [head, ''];
  for (const f of res.findings) lines.push(...findingLines(f));
  for (const w of res.warnings) lines.push('', `warning: ${w}`);
  lines.push('', `Reproduce: whoflaked --seed ${res.seed}`);
  return lines.join('\n');
}

export function bisectResult(r) {
  const inv = r.investigation;
  const fake = { id: r.target, category: r.verdict === 'victim' || r.verdict === 'brittle' ? r.verdict : r.verdict === 'nondeterministic' ? 'nondeterministic' : r.verdict, investigation: inv, runs: 0 };
  const line = inv ? culpritLine(fake) : null;
  const lv = inv ? leakView(fake) : null;
  return {
    test: r.target,
    verdict: r.verdict,
    inSuite: r.inSuite,
    alone: r.alone,
    seed: r.seed,
    culprits: line ? line.ids : [],
    culpritConfirmed: line ? !!line.confirmed : false,
    note: r.note || (inv && inv.note) || null,
    error: r.error || null,
    fingerprint: lv ? { status: lv.status, lines: lv.lines, note: lv.note } : null,
    suggestion: (lv && lv.suggestion) || null,
    hint: fixHint(fake),
  };
}

const VERDICT_TEXT = {
  victim: 'order-dependent: passes alone, fails after another test',
  brittle: 'order-dependent: fails alone, passes only after another test',
  nondeterministic: 'non-deterministic: not caused by another test',
  broken: 'always failing (not flaky)',
  stable: 'stable: no problem seen',
  skipped: 'skipped',
  inconclusive: 'inconclusive',
};

export function bisectText(r) {
  const lines = [`${r.test}`, `verdict: ${r.verdict} — ${VERDICT_TEXT[r.verdict] || r.verdict}`];
  if (r.culprits.length) lines.push(`${r.verdict === 'brittle' ? 'needs' : 'fails after'}${r.culpritConfirmed ? '' : ' (unconfirmed)'}: ${r.culprits.join(', ')}`);
  if (r.note) lines.push(`note: ${r.note}`);
  if (r.fingerprint && r.fingerprint.lines.length) lines.push(`leaked: ${r.fingerprint.lines.join('; ')}`);
  if (r.suggestion) lines.push(`fix: ${r.suggestion.title}`, ...String(r.suggestion.code || '').trimEnd().split('\n').map((l) => `  ${l}`));
  else if (r.hint) lines.push(`fix: ${r.hint}`);
  return lines.join('\n');
}

export { TITLES };
