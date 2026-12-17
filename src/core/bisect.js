import { candidatesBefore, safeInvestigate } from './detect.js';
import { seedStream, randomSeed } from './rng.js';
import { attachLeak } from './fingerprint.js';

export function resolveTarget(query, ids) {
  if (ids.includes(query)) return query;
  const q = query.toLowerCase();
  const hits = ids.filter((id) => id.toLowerCase().includes(q));
  if (hits.length === 1) return hits[0];
  if (hits.length === 0) {
    const err = new Error(`No test matches "${query}". Use the id exactly as whoflaked or your runner prints it.`);
    err.code = 'NO_MATCH';
    throw err;
  }
  const err = new Error(`"${query}" matches ${hits.length} tests; be more specific:\n  ${hits.slice(0, 10).join('\n  ')}${hits.length > 10 ? '\n  …' : ''}`);
  err.code = 'AMBIGUOUS';
  throw err;
}

/** Explain one test: is it order-dependent, and which test is to blame? */
export async function bisect(session, query, { shuffles = 10, seed = randomSeed(), budget = 40, fingerprint = true } = {}) {
  const nextSeed = seedStream(seed);
  const baseline = await session.execute({ ids: null, seed: null }, 'baseline');
  const id = resolveTarget(query, [...baseline.status.keys()]);
  const inSuite = baseline.status.get(id);
  const aloneRun = await session.execute({ ids: [id], seed: null }, 'alone');
  const alone = aloneRun.status.get(id) ?? 'missing';
  const out = { target: id, seed, inSuite, alone, error: baseline.errors.get(id) || aloneRun.errors.get(id) };

  if (inSuite === 'skipped' || alone === 'skipped') return { ...out, verdict: 'skipped', note: 'The test is skipped, so there is nothing to explain.' };
  if (alone === 'missing') return { ...out, verdict: 'inconclusive', note: 'The test did not run when selected on its own.' };

  let mode = null;
  let start = null;
  if (inSuite === 'failed' && alone === 'passed') { mode = 'victim'; start = baseline; }
  else if (inSuite === 'passed' && alone === 'failed') { mode = 'brittle'; start = baseline; }
  else if (inSuite === 'failed' && alone === 'failed') {
    for (let i = 0; i < 2; i++) {
      const r = await session.execute({ ids: [id], seed: null }, 'alone again');
      if (r.status.get(id) === 'passed') return { ...out, verdict: 'nondeterministic', note: 'It failed and passed on its own with nothing else running: the cause is timing, randomness or the environment, not another test.' };
    }
    return { ...out, verdict: 'broken', note: 'It fails every time, also on its own: a real failure, not an order problem.' };
  } else {
    for (let i = 0; i < shuffles && session.runner.canShuffle; i++) {
      const r = await session.execute({ ids: null, seed: nextSeed() }, 'shuffled');
      if (r.status.get(id) === 'failed') { mode = 'victim'; start = r; break; }
    }
    if (!mode) return { ...out, verdict: 'stable', note: `Passed in the normal order, on its own and in ${shuffles} shuffled orders.` };
  }

  const candidates = candidatesBefore(session, start.order, id);
  const investigation = await safeInvestigate(session, { target: id, mode, candidates, budget, nextSeed });
  await attachLeak(session, investigation, { enabled: fingerprint });
  if (investigation.status === 'not-reproduced' || investigation.cause === 'no-candidate-before') {
    return { ...out, verdict: 'nondeterministic', startSeed: start.seed, investigation, note: investigation.note };
  }
  return { ...out, verdict: mode, startSeed: start.seed, investigation };
}
