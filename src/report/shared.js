import { pct } from '../core/stats.js';
import { leakLines } from '../core/fingerprint.js';

export const ORDER = ['victim', 'brittle', 'nondeterministic', 'broken'];

export const TITLES = {
  victim: 'Order-dependent: polluted by another test',
  brittle: 'Order-dependent: needs another test to run first',
  nondeterministic: 'Non-deterministic',
  broken: 'Always failing (not flaky)',
};

export const SHORT = {
  victim: 'order-dependent (polluted)',
  brittle: 'order-dependent (needs setup)',
  nondeterministic: 'non-deterministic',
  broken: 'always failing',
};

export function rate(t) {
  if (!t.runs) return '';
  return `failed ${t.fails}/${t.runs} runs (${pct(t.failRate)}; 95% CI ${pct(t.ci[0])}–${pct(t.ci[1])})`;
}

export function culpritLine(t) {
  const inv = t.investigation;
  if (!inv) return null;
  const who = inv.mode === 'brittle' ? 'passes only after' : 'fails after';
  switch (inv.status) {
    case 'found':
    case 'combination':
      if (inv.culprits.length) {
        return { label: `${who}${inv.culprits.length > 1 ? ' all of' : ''}`, ids: inv.culprits, confirmed: inv.confirmed, note: inv.note, probes: inv.probes };
      }
      return { label: 'caused by several of', ids: inv.candidates, confirmed: false, note: inv.note, probes: inv.probes };
    case 'budget':
      return { label: 'cause is one of', ids: inv.candidates, confirmed: false, note: inv.note, probes: inv.probes };
    default:
      return { label: null, ids: [], confirmed: false, note: inv.note, probes: inv.probes };
  }
}

export function fixHint(t) {
  if (t.category === 'victim') return 'Make the culprit clean up after itself (reset module state, restore mocks, delete files), or give this test its own fresh state in a beforeEach.';
  if (t.category === 'brittle') return 'Move the setup this test silently relies on into its own beforeEach/fixture, so it passes in any order.';
  if (t.category === 'nondeterministic' && t.leak) return 'Find what the suite writes outside memory and never removes (temp files, fixtures dirs, databases); clean it up in afterEach/afterAll or use a fresh temp dir per run.';
  if (t.category === 'nondeterministic') return 'Look for timing (sleeps, timeouts), randomness, real clocks, network or shared external resources.';
  return null;
}

/** What the culprit leaves behind, for every report format. null when nothing was measured. */
export function leakView(t) {
  const leak = t.investigation && t.investigation.leak;
  if (!leak) return null;
  return { lines: leakLines(leak), note: leak.note || null, suggestion: leak.suggestion || null, status: leak.status, covers: leak.covers || [] };
}

export function runsSummary(r) {
  const fullRuns = r.runs.filter((x) => x.requested === null);
  const full = fullRuns.length;
  const shuffled = fullRuns.filter((x) => x.kind === 'shuffled').length;
  const rechecks = fullRuns.filter((x) => x.kind === 'confirm shuffle').length;
  const targeted = r.runs.length - full;
  const breakdown = `${r.repeat} in order, ${shuffled} shuffled${rechecks ? `, ${rechecks} re-check${rechecks === 1 ? '' : 's'}` : ''}`;
  return { full, targeted, shuffled, rechecks, breakdown, seconds: r.runs.reduce((s, x) => s + x.ms, 0) / 1000 };
}
