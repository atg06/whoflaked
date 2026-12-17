/**
 * Find which earlier test(s) change the outcome of `target`.
 *
 * mode "victim":  target passes alone but fails after some earlier test (a
 *                 polluter leaves state behind).
 * mode "brittle": target fails alone but passes after some earlier test (a
 *                 state-setter does work the target silently relies on).
 *
 * The search is adaptive group testing that only trusts what it observes:
 * every probe runs a subset H of the candidates plus the target, and the
 * runner's own report says which members of H really ran before the target
 * (Jest and Vitest cannot reorder tests inside a file, so that matters).
 *   - target shows the behaviour -> the culprit is among those that ran before it
 *   - target does not            -> those that ran before it are cleared
 * With one culprit (the common case) that is a binary search. If the set
 * empties, several tests act together; where the runner lets whoflaked fix
 * the order, classic delta debugging (ddmin) then finds a minimal set.
 */
export async function narrow(session, { target, mode, candidates, budget = 40, nextSeed }) {
  const runner = session.runner;
  const isBad = (status) => (mode === 'victim' ? status === 'failed' : status === 'passed');
  let probes = 0;
  const notes = [];

  const sameFileAsTarget = (id) => session.sameFile(id, target);
  const controllable = (set) =>
    runner.orderControl === 'exact' || (runner.orderControl === 'files' && !set.some(sameFileAsTarget));

  // Jest/Vitest keep definition order inside a file: a same-file test defined
  // after the target can only run before it in a shuffled order.
  const needShuffle = (set) =>
    !controllable(set) && set.some((id) => sameFileAsTarget(id) && !session.definedBefore(id, target));

  function arrange(set) {
    if (runner.orderControl === 'exact') return [...set, target];
    // Other files first (Jest orders files for us), the target's own file last.
    return [...set.filter((id) => !sameFileAsTarget(id)), ...set.filter(sameFileAsTarget), target];
  }

  /** Run `set` + target. Returns { bad, before } or null when the target did not run. */
  async function probe(set, { shuffled = false } = {}) {
    probes++;
    const seed = shuffled ? nextSeed() : null;
    const r = await session.execute({ ids: arrange(set), seed }, `${mode === 'victim' ? 'find polluter' : 'find setter'} of ${shortName(target)}`);
    const status = r.status.get(target);
    if (!status || status === 'skipped') return null;
    // Everything the runner really ran before the target counts, requested or
    // not: a name collision can run a test nobody asked for, and it may be
    // the culprit. Where the runner only offers same-file candidates, keep to those.
    const at = r.order.indexOf(target);
    let before = r.order.slice(0, at);
    if (runner.candidateScope === 'same-file') before = before.filter(sameFileAsTarget);
    return { bad: isBad(status), before, seed };
  }

  /** Probe until at least one member of `set` runs before the target (or give up). */
  async function informativeProbe(set) {
    let res = await probe(set, { shuffled: needShuffle(set) });
    let tries = 0;
    while (res && res.before.length === 0 && !res.bad && !controllable(set) && tries < 4 && probes < budget) {
      res = await probe(set, { shuffled: true });
      tries++;
    }
    return res;
  }

  const result = (status, extra = {}) => ({ target, mode, status, probes, notes, culprits: [], candidates: [], confirmed: false, ...extra });

  // 1+2. Reproduce, then binary-search under the single-culprit assumption.
  // Until the behaviour has been seen once, every probe uses all remaining
  // candidates; a probe that does not show it still clears whatever really
  // ran before the target.
  let C = [...candidates];
  if (C.length === 0) return result('inconclusive', { note: 'No test ran before it, so nothing earlier can be responsible.' });
  let sawBad = false;
  let knownBad = [...C];
  let retried = false;
  while ((C.length > 1 || !sawBad) && C.length > 0 && probes < budget) {
    const H = sawBad ? C.slice(0, Math.ceil(C.length / 2)) : C;
    const res = await informativeProbe(H);
    if (!res) return result('inconclusive', { note: 'The test did not run when whoflaked selected it with other tests (is its name generated at run time?).' });
    if (res.bad) {
      if (res.before.length === 0) {
        return result('inconclusive', { cause: 'no-candidate-before', note: 'It showed the behaviour with no candidate before it: the cause is probably not another test (timing, randomness, environment).' });
      }
      sawBad = true;
      // No progress (extra tests ran along, so the probe could not exclude
      // anything): rotate so the next split groups the candidates differently.
      const stalled = H.length < C.length && res.before.length >= C.length && res.before.every((id) => C.includes(id));
      C = stalled && C.length > 1 ? [...C.slice(H.length), ...C.slice(0, H.length)] : res.before;
      knownBad = [...res.before];
      continue;
    }
    if (!sawBad && controllable(H) && !retried) {
      // Same order as the run that showed it, but no luck: allow one re-try
      // before calling it non-reproducible.
      retried = true;
      continue;
    }
    const cleared = new Set(res.before);
    if (cleared.size === 0) {
      notes.push('Some probes could not place a candidate before the test; the result may be less certain.');
      C = [...C.slice(H.length), ...H];
      continue;
    }
    C = C.filter((id) => !cleared.has(id));
  }

  if (!sawBad) {
    return result('not-reproduced', {
      note: mode === 'victim'
        ? `It passed every time whoflaked re-ran it after the tests that preceded it (${probes} runs), so this failure did not reproduce: treat it as non-deterministic.`
        : `It kept failing when re-run after the tests that preceded it (${probes} runs), so whoflaked could not find what made it pass.`,
    });
  }

  if (probes >= budget && C.length > 1) {
    return result('budget', { candidates: C, note: `Stopped after ${probes} runs (--budget). The cause is one of these ${C.length} tests.` });
  }

  // 3. A single survivor of elimination must show the behaviour on its own;
  // if it does not, several tests act together.
  const contradictedNote = 'The behaviour showed up once but did not repeat when the suspected test(s) ran again, so no culprit is reported: treat the test as non-deterministic.';
  let contradictedSingle = false;
  if (C.length === 1 && probes >= budget) {
    return result('budget', { candidates: C, note: `Stopped after ${probes} runs (--budget) before the last suspect could be re-checked on its own. It is the most likely cause, but unconfirmed.` });
  }
  if (C.length === 1) {
    const c = await confirm(C);
    if (c.agree >= 2) return result('found', { culprits: C, confirmed: true });
    if (!c.contradicted) {
      return result('found', { culprits: C, confirmed: false, note: probes >= budget ? 'Found by elimination; the --budget ran out during the re-check. Treat it as the most likely cause.' : 'Found by elimination but could not be re-checked on its own; treat it as the most likely cause.' });
    }
    contradictedSingle = true;
  }
  if (controllable(knownBad)) {
    const { set: min, complete } = await ddmin(knownBad);
    if (!complete) {
      return result('budget', { candidates: min, note: `Stopped after ${probes} runs (--budget) before the set could be minimised. The cause is within these ${min.length} tests; none is confirmed.` });
    }
    if (min.length) {
      if (contradictedSingle && min.length === 1 && min[0] === C[0]) return result('inconclusive', { cause: 'contradicted', note: contradictedNote });
      const c = await confirm(min);
      if (c.contradicted) return result('inconclusive', { cause: 'contradicted', note: contradictedNote });
      return result(min.length > 1 ? 'combination' : 'found', {
        culprits: min,
        confirmed: c.agree >= 2,
        note: min.length > 1
          ? 'No single earlier test is enough: it takes all of these together.'
          : c.agree < 2 ? 'Could not be re-checked within --budget; treat it as the most likely cause.' : undefined,
      });
    }
  }
  if (contradictedSingle) return result('inconclusive', { cause: 'contradicted', note: contradictedNote });
  return result('combination', { candidates: knownBad, note: 'No single earlier test is enough; it takes several of these together.' });

  async function ddmin(input) {
    let c = [...input];
    let n = 2;
    let complete = true;
    const test = async (set) => {
      if (probes >= budget) { complete = false; return false; }
      const r = await probe(set);
      return Boolean(r && r.bad);
    };
    while (c.length >= 2) {
      if (probes >= budget) { complete = false; break; }
      const size = Math.ceil(c.length / n);
      const chunks = [];
      for (let i = 0; i < c.length; i += size) chunks.push(c.slice(i, i + size));
      let reduced = false;
      for (const chunk of chunks) {
        if (await test(chunk)) { c = chunk; n = 2; reduced = true; break; }
      }
      if (!reduced) {
        for (let i = 0; i < chunks.length && !reduced; i++) {
          const comp = chunks.filter((_, j) => j !== i).flat();
          if (comp.length && comp.length < c.length && (await test(comp))) { c = comp; n = Math.max(n - 1, 2); reduced = true; }
        }
      }
      if (!reduced) {
        if (n >= c.length) break;
        n = Math.min(n * 2, c.length);
      }
    }
    return { set: c, complete };
  }

  // Confirm: culprit(s) then target must show the behaviour twice in a row.
  async function confirm(culprits) {
    let agree = 0;
    let attempts = 0;
    let contradicted = false;
    const shuffle = needShuffle(culprits);
    while (agree < 2 && attempts < 10 && probes < budget) {
      attempts++;
      const r = await probe(culprits, { shuffled: shuffle });
      if (!r) break;
      if (!culprits.every((id) => r.before.includes(id))) continue;
      if (r.bad) agree++;
      else { contradicted = true; break; }
    }
    return { agree, contradicted };
  }
}

export function shortName(id) {
  const parts = id.split(/ > |::/);
  return parts[parts.length - 1];
}
