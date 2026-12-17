import { narrow } from './narrow.js';
import { RunnerError } from './session.js';
import { wilson } from './stats.js';
import { seedStream, randomSeed } from './rng.js';
import { attachLeak } from './fingerprint.js';

/**
 * Categories, from most to least actionable:
 *   victim        passes alone, fails after a specific earlier test (polluter)
 *   brittle       fails alone, passes only after an earlier test (state-setter)
 *   nondeterministic  flips between pass and fail in the same order
 *   broken        fails every time, also alone: a plain failing test, not flaky
 *   stable        passed every time
 */
export async function detect(session, opts) {
  const { repeat = 3, shuffles = 5, seed = randomSeed(), investigate = true, fingerprint = true, maxInvestigations = 10, budget = 40, log = () => {} } = opts;
  const nextSeed = seedStream(seed);
  const all = [];

  for (let i = 0; i < repeat; i++) {
    all.push(await session.execute({ ids: null, seed: null }, i === 0 ? 'baseline' : 'repeat'));
  }
  const shuffleSeeds = [];
  if (session.runner.canShuffle) {
    for (let i = 0; i < shuffles; i++) {
      const s = nextSeed();
      shuffleSeeds.push(s);
      all.push(await session.execute({ ids: null, seed: s }, 'shuffled'));
    }
  }

  const ids = [];
  const seen = new Set();
  for (const r of all) for (const id of r.status.keys()) if (!seen.has(id)) { seen.add(id); ids.push(id); }

  const tests = new Map();
  for (const id of ids) {
    const outcomes = all.map((r) => ({ run: r.index, kind: r.kind, seed: r.seed, status: r.status.get(id) ?? 'missing' }));
    tests.set(id, { id, outcomes, error: firstError(all, id) });
  }

  const executed = (o) => o.status === 'passed' || o.status === 'failed';
  const reruns = new Map(); // seed -> rerun result
  const warnings = new Set();

  for (const t of tests.values()) {
    const ran = t.outcomes.filter(executed);
    const fails = ran.filter((o) => o.status === 'failed').length;
    t.runs = ran.length;
    t.fails = fails;
    if (ran.length === 0) { t.category = 'skipped'; continue; }
    if (fails === 0) { t.category = 'stable'; continue; }
    const same = ran.filter((o) => o.seed === null).map((o) => o.status);
    if (new Set(same).size > 1) {
      t.category = 'nondeterministic';
      const leak = same.length >= 2 && same[0] === 'passed' && same.slice(1).every((s) => s === 'failed');
      t.leak = leak;
      t.evidence = leak
        ? 'passed on the first run, then failed on every later run in the same order: something outlives the test process (a file, a database row, a cache on disk)'
        : 'flipped between pass and fail with the order unchanged';
      continue;
    }
    if (fails === ran.length) { t.category = 'always-fails'; continue; }
    // Same result every time in the default order, different in some shuffle.
    const baselineStatus = same[0] ?? null;
    const odd = ran.find((o) => o.seed !== null && o.status !== baselineStatus) || ran.find((o) => o.seed !== null);
    t.candidateRun = odd.run;
    t.category = 'order?';
    if (!reruns.has(odd.seed)) reruns.set(odd.seed, null);
  }

  // Confirm order-dependence: re-run each shuffle that disagreed with the baseline.
  for (const s of reruns.keys()) {
    const r = await session.execute({ ids: null, seed: s }, 'confirm shuffle');
    reruns.set(s, r);
    all.push(r);
  }
  // Re-check runs are full runs: record them for every test.
  for (const t of tests.values()) {
    for (const r of reruns.values()) {
      t.outcomes.push({ run: r.index, kind: 'confirm shuffle', seed: r.seed, status: r.status.get(t.id) ?? 'missing' });
    }
  }
  for (const t of tests.values()) {
    const checks = t.outcomes.filter((o) => o.kind === 'confirm shuffle');
    if (t.category === 'stable' && checks.some((o) => o.status === 'failed')) {
      t.category = 'nondeterministic';
      t.evidence = 'passed in every run except a re-check of the same order';
      continue;
    }
    if (t.category !== 'order?') continue;
    const odd = t.outcomes.find((o) => o.run === t.candidateRun);
    const again = checks.find((o) => o.seed === odd.seed).status;
    if (again === odd.status) {
      t.category = 'order-dependent';
    } else {
      t.category = 'nondeterministic';
      t.evidence = `seed ${odd.seed} gave ${odd.status} once and ${again} on the re-run`;
    }
  }

  // Run order-dependent and always-failing tests alone to tell the kinds apart.
  for (const t of tests.values()) {
    if (t.category !== 'order-dependent' && t.category !== 'always-fails') continue;
    const r = await session.execute({ ids: [t.id], seed: null }, `alone: ${t.id}`);
    const alone = r.status.get(t.id) ?? 'missing';
    t.alone = alone;
    if (alone === 'missing' || alone === 'skipped') {
      // We cannot tell polluted from needs-setup without the solo run;
      // "always fails" stays a plain failure, a confirmed order effect is
      // treated as polluted (the far more common kind).
      t.category = t.category === 'always-fails' ? 'broken' : 'victim';
      t.evidence = 'whoflaked could not run this test on its own, so the kind of order-dependence is a best guess';
      warnings.add(`Could not select single tests with ${session.runner.label} ${session.info?.version ?? ''}: please report this at https://github.com/atg06/whoflaked/issues`);
      continue;
    }
    if (t.category === 'always-fails') {
      if (alone === 'failed') { t.category = 'broken'; t.evidence = 'failed in every run and on its own'; }
      else { t.category = 'victim'; t.evidence = 'failed in every full run but passes on its own'; }
    } else {
      t.category = alone === 'failed' ? 'brittle' : 'victim';
      t.evidence = alone === 'failed'
        ? 'fails on its own; passes only when certain tests run first'
        : 'passes on its own; fails only when certain tests run first';
    }
  }

  // Find the polluter / state-setter for each order-dependent test.
  const toInvestigate = [...tests.values()].filter((t) => t.category === 'victim' || t.category === 'brittle');
  let investigated = 0;
  if (investigate) {
    for (const t of toInvestigate) {
      if (investigated >= maxInvestigations) { t.investigation = { status: 'skipped', note: `Not investigated (--max-investigations ${maxInvestigations}).` }; continue; }
      investigated++;
      const mode = t.category;
      const wantStatus = mode === 'victim' ? 'failed' : 'passed';
      // The observed run with the fewest tests before the target is the cheapest start.
      let best = null;
      for (const r of all) {
        if (r.requested !== null) continue;
        if (r.status.get(t.id) !== wantStatus) continue;
        const cands = candidatesBefore(session, r.order, t.id);
        if (!best || cands.length < best.length) best = cands;
      }
      if (!best) { t.investigation = { status: 'inconclusive', note: 'No full run showed the behaviour to start from.' }; continue; }
      log(`  investigating ${t.id}`);
      t.investigation = await safeInvestigate(session, { target: t.id, mode, candidates: best, budget, nextSeed });
      // One extra run for a confirmed culprit: what does it leave behind?
      await attachLeak(session, t.investigation, { enabled: fingerprint });
      // Not reproducible, or it misbehaved with nothing before it: the cause is
      // not another test, so call it what it is and keep the explanation.
      if (t.investigation.status === 'not-reproduced' || t.investigation.cause === 'no-candidate-before') {
        t.category = 'nondeterministic';
        t.evidence = t.investigation.note;
      }
    }
  }

  for (const t of tests.values()) {
    const ran = t.outcomes.filter(executed);
    t.runs = ran.length;
    t.fails = ran.filter((o) => o.status === 'failed').length;
    if (t.runs) {
      t.failRate = t.fails / t.runs;
      t.ci = wilson(t.fails, t.runs);
    }
  }

  const list = [...tests.values()];
  const by = (c) => list.filter((t) => t.category === c);
  return {
    seed,
    repeat,
    shuffleSeeds,
    runner: { name: session.runner.name, label: session.runner.label, ...session.info },
    runs: session.runs,
    totals: {
      tests: list.length,
      stable: by('stable').length,
      victim: by('victim').length,
      brittle: by('brittle').length,
      nondeterministic: by('nondeterministic').length,
      broken: by('broken').length,
      skipped: by('skipped').length,
    },
    tests: list,
    fileErrors: dedupeFileErrors(all),
    warnings: [...warnings],
    duplicates: [...session.duplicates],
  };
}

export function candidatesBefore(session, order, target) {
  const at = order.indexOf(target);
  if (at < 0) return [];
  const before = order.slice(0, at);
  return session.runner.candidateScope === 'same-file' ? before.filter((id) => session.sameFile(id, target)) : before;
}

function firstError(runs, id) {
  for (const r of runs) if (r.errors.has(id)) return r.errors.get(id);
  return undefined;
}

function dedupeFileErrors(runs) {
  const seen = new Map();
  for (const r of runs) for (const e of r.fileErrors) {
    const key = `${e.file}|${e.error}`;
    if (!seen.has(key)) seen.set(key, e);
  }
  return [...seen.values()];
}

/** narrow() for one test; a failure in it must not take the whole run down. */
export async function safeInvestigate(session, args) {
  try {
    return await narrow(session, args);
  } catch (err) {
    if (err instanceof RunnerError && err.timedOut) throw err;
    return { target: args.target, mode: args.mode, status: 'inconclusive', probes: 0, notes: [], culprits: [], candidates: [], confirmed: false, note: err.message };
  }
}
