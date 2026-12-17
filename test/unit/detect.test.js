import test from 'node:test';
import assert from 'node:assert/strict';
import { detect } from '../../src/core/detect.js';
import { fakeSession } from '../helpers/fake.js';

const files = {
  'state.test': ['starts empty', 'stores item', 'reports zero', 'switch locale', 'uses locale'],
  'math.test': ['adds', 'broken', 'flaky service', 'leaky db'],
};

let flip = 0;
let db = false;
const behaviour = (id, before, runIndex) => {
  const has = (n) => before.has(n);
  switch (id) {
    case 'state.test > starts empty': return !has('state.test > stores item');
    case 'state.test > reports zero': return !has('state.test > stores item');
    case 'state.test > uses locale': return has('state.test > switch locale');
    case 'math.test > broken': return false;
    case 'math.test > flaky service': return flip++ % 2 === 0;
    case 'math.test > leaky db': { const ok = !db; db = true; void runIndex; return ok; }
    default: return true;
  }
};

test('classifies every kind of unstable test and names culprits', async () => {
  const s = fakeSession({ files, behaviour });
  const r = await detect(s, { repeat: 3, shuffles: 6, seed: 11 });
  const cat = Object.fromEntries(r.tests.map((t) => [t.id, t.category]));
  assert.equal(cat['state.test > reports zero'], 'victim');
  assert.equal(cat['math.test > broken'], 'broken');
  assert.equal(cat['math.test > flaky service'], 'nondeterministic');
  assert.equal(cat['math.test > leaky db'], 'nondeterministic');
  assert.equal(cat['math.test > adds'], 'stable');
  const leaky = r.tests.find((t) => t.id === 'math.test > leaky db');
  assert.equal(leaky.leak, true);
  const reports = r.tests.find((t) => t.id === 'state.test > reports zero');
  assert.deepEqual(reports.investigation.culprits, ['state.test > stores item']);
  assert.ok(reports.ci[0] <= reports.failRate && reports.failRate <= reports.ci[1]);
  // These two only show up in some shuffles; with this seed both do.
  assert.equal(cat['state.test > starts empty'], 'victim');
  assert.equal(cat['state.test > uses locale'], 'brittle');
  const uses = r.tests.find((t) => t.id === 'state.test > uses locale');
  assert.deepEqual(uses.investigation.culprits, ['state.test > switch locale']);
  assert.equal(r.totals.tests, 9);
});

test('--no-investigate classifies without targeted culprit searches', async () => {
  flip = 0; db = false;
  const s = fakeSession({ files, behaviour });
  const r = await detect(s, { repeat: 2, shuffles: 4, seed: 11, investigate: false });
  assert.ok(r.tests.every((t) => !t.investigation));
  assert.ok(!s.calls.some((p) => p.ids && p.ids.length > 1));
});

test('a fully stable suite produces no findings', async () => {
  const s = fakeSession({ files, behaviour: () => true });
  const r = await detect(s, { repeat: 2, shuffles: 2, seed: 5 });
  assert.equal(r.totals.stable, 9);
  assert.equal(r.totals.victim + r.totals.brittle + r.totals.nondeterministic + r.totals.broken, 0);
});

test('same seed, same report', async () => {
  const run = async () => {
    flip = 0; db = false;
    const s = fakeSession({ files, behaviour });
    const r = await detect(s, { repeat: 3, shuffles: 5, seed: 99 });
    return r.tests.map((t) => `${t.id}:${t.category}:${t.investigation?.culprits?.join('+') ?? ''}`).join('\n');
  };
  assert.equal(await run(), await run());
});

// ---- OZ-008 ----
import { bisect } from '../../src/core/bisect.js';
import { RunnerError } from '../../src/core/session.js';

test('[OZ-008] p3a: bisect on a purely non-deterministic failure says nondeterministic and keeps the note', async () => {
  const s = fakeSession({ files: { 'a.test': ['p', 'q', 'r', 's'], 'v.test': ['t'] }, behaviour: (id, b, n) => id !== 'v.test > t' || n !== 0 });
  const r = await bisect(s, 'v.test > t', { seed: 1 });
  assert.equal(r.verdict, 'nondeterministic');
  assert.equal(r.investigation.status, 'not-reproduced');
  assert.ok(r.note && r.note.length > 10);
  for (const k of ['target', 'seed', 'inSuite', 'alone']) assert.ok(k in r, k);
});

test('[OZ-008] detect: not-reproduced investigation moves the test to nondeterministic with evidence', async () => {
  // Fails in full shuffled runs (when p and q precede it) but never in targeted runs.
  const T = 'v.test > t';
  let targeted = false;
  const s = fakeSession({
    files: { 'a.test': ['p', 'q'], 'v.test': ['t'] },
    behaviour: (id, before) => id !== T || targeted || !(before.has('a.test > p') && before.has('a.test > q')),
  });
  const orig = s.execute;
  s.execute = async (plan, kind) => { targeted = Boolean(plan.ids); return orig(plan, kind); };
  const r = await detect(s, { repeat: 1, shuffles: 12, seed: 3 });
  const t = r.tests.find((x) => x.id === T);
  assert.equal(t.investigation.status, 'not-reproduced');
  assert.equal(t.category, 'nondeterministic');
  assert.equal(t.evidence, t.investigation.note);
  assert.equal(r.totals.nondeterministic, 1);
});

test('[OZ-008] an investigation that throws does not crash the run; others continue', async () => {
  const files = { 'state.test': ['starts empty', 'stores item', 'reports zero', 'other'], 'x.test': ['uses'] };
  const beh = (id, before) => {
    if (id === 'state.test > starts empty' || id === 'state.test > reports zero') return !before.has('state.test > stores item');
    return true;
  };
  let first = true;
  const s = fakeSession({
    files, behaviour: beh,
    throwOn: (plan) => {
      if (plan.ids && plan.ids.length > 1 && first) { first = false; const e = new Error('argument list too long'); e.code = 'ARG_TOO_LONG'; throw e; }
    },
  });
  const r = await detect(s, { repeat: 2, shuffles: 6, seed: 11 });
  const inv = r.tests.filter((t) => t.investigation);
  assert.ok(inv.length >= 2, 'both order-dependent tests were investigated');
  const failed = inv.filter((t) => t.investigation.status === 'inconclusive' && /too long/.test(t.investigation.note));
  assert.equal(failed.length, 1);
  assert.ok(inv.some((t) => t.investigation.status === 'found'), 'the other investigation still completed');
});

test('[OZ-008] a timeout RunnerError from an investigation is rethrown', async () => {
  const files = { 'state.test': ['starts empty', 'stores item'] };
  const s = fakeSession({
    files, behaviour: (id, before) => id !== 'state.test > starts empty' || !before.has('state.test > stores item'),
    throwOn: (plan) => { if (plan.ids && plan.ids.length > 1) throw new RunnerError('timed out', '', { timedOut: true }); },
  });
  await assert.rejects(detect(s, { repeat: 2, shuffles: 6, seed: 11 }), (e) => e instanceof RunnerError && e.timedOut);
});
