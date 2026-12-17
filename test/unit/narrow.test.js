import test from 'node:test';
import assert from 'node:assert/strict';
import { narrow } from '../../src/core/narrow.js';
import { seedStream } from '../../src/core/rng.js';
import { fakeSession } from '../helpers/fake.js';

const many = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

function suite(extra = {}) {
  return {
    'a.test': [...many('a', 20), 'polluter', ...many('b', 20)],
    'v.test': [...many('c', 10), 'victim', 'setter', 'brittle', 'combo1', 'combo2', 'combinedVictim'],
    ...extra,
  };
}

const behaviour = (id, before) => {
  if (id.endsWith('> victim')) return !before.has('a.test > polluter');
  if (id.endsWith('> brittle')) return before.has('v.test > setter');
  if (id.endsWith('> combinedVictim')) return !(before.has('v.test > combo1') && before.has('v.test > combo2'));
  return true;
};

for (const orderControl of ['exact', 'files']) {
  test(`finds a single polluter among ${orderControl === 'exact' ? '30+' : 'cross-file'} candidates (${orderControl})`, async () => {
    const s = fakeSession({ files: suite(), behaviour, orderControl });
    const cands = [...many('a.test > a', 20), 'a.test > polluter', ...many('a.test > b', 20), ...many('v.test > c', 10)];
    const res = await narrow(s, { target: 'v.test > victim', mode: 'victim', candidates: cands, budget: 40, nextSeed: seedStream(1) });
    assert.equal(res.status, 'found');
    assert.deepEqual(res.culprits, ['a.test > polluter']);
    assert.equal(res.confirmed, true);
    // log2(51) ≈ 6 halvings + reproduce + 2 confirmations: far below the budget.
    assert.ok(res.probes <= 12, `took ${res.probes} probes`);
  });
}

test('finds a state-setter for a brittle test', async () => {
  const s = fakeSession({ files: suite(), behaviour });
  const cands = [...many('a.test > a', 20), ...many('v.test > c', 10), 'v.test > victim', 'v.test > setter'];
  const res = await narrow(s, { target: 'v.test > brittle', mode: 'brittle', candidates: cands, nextSeed: seedStream(2) });
  assert.equal(res.status, 'found');
  assert.deepEqual(res.culprits, ['v.test > setter']);
  assert.equal(res.confirmed, true);
});

test('falls back to delta debugging when two tests act together', async () => {
  const s = fakeSession({ files: suite(), behaviour });
  const cands = [...many('v.test > c', 10), 'v.test > combo1', ...many('a.test > a', 6), 'v.test > combo2'];
  const res = await narrow(s, { target: 'v.test > combinedVictim', mode: 'victim', candidates: cands, budget: 80, nextSeed: seedStream(3) });
  assert.equal(res.status, 'combination');
  assert.deepEqual([...res.culprits].sort(), ['v.test > combo1', 'v.test > combo2']);
  assert.equal(res.confirmed, true);
});

test('within-file polluter defined after the victim is found through shuffles (Vitest/Jest)', async () => {
  // victim is defined before its polluter, like `cache starts empty` / `stores an item`.
  const files = { 'one.test': ['x1', 'victim', 'x2', 'x3', 'polluter', 'x4'] };
  const beh = (id, before) => !(id === 'one.test > victim' && before.has('one.test > polluter'));
  const s = fakeSession({ files, behaviour: beh, orderControl: 'none', candidateScope: 'same-file' });
  const cands = ['one.test > x3', 'one.test > polluter', 'one.test > x1', 'one.test > x4'];
  const res = await narrow(s, { target: 'one.test > victim', mode: 'victim', candidates: cands, nextSeed: seedStream(4) });
  assert.equal(res.status, 'found');
  assert.deepEqual(res.culprits, ['one.test > polluter']);
  assert.equal(res.confirmed, true);
  assert.ok(s.calls.some((p) => p.seed != null), 'should have used shuffled probes');
});

test('reports a non-reproducible failure instead of blaming a test', async () => {
  const s = fakeSession({ files: suite(), behaviour: () => true });
  const res = await narrow(s, { target: 'v.test > victim', mode: 'victim', candidates: many('a.test > a', 8), nextSeed: seedStream(5) });
  assert.equal(res.status, 'not-reproduced');
  assert.deepEqual(res.culprits, []);
});


test('respects the budget', async () => {
  const s = fakeSession({ files: suite(), behaviour });
  const cands = [...many('a.test > a', 20), 'a.test > polluter', ...many('a.test > b', 20)];
  const res = await narrow(s, { target: 'v.test > victim', mode: 'victim', candidates: cands, budget: 3, nextSeed: seedStream(7) });
  assert.equal(res.status, 'budget');
  assert.ok(res.candidates.includes('a.test > polluter'));
  assert.ok(res.candidates.length < cands.length);
});

test('empty candidate list is inconclusive', async () => {
  const s = fakeSession({ files: suite(), behaviour });
  const res = await narrow(s, { target: 'v.test > victim', mode: 'victim', candidates: [], nextSeed: seedStream(8) });
  assert.equal(res.status, 'inconclusive');
});

// ---- OZ-008 ----

test('[OZ-008] p1: name collision runs an unrequested test; the real culprit is blamed', async () => {
  const files = { 'a.test': ['x', 'works'], 'b.test': ['works'], 'v.test': ['victim'] };
  const beh = (id, before) => id !== 'v.test > victim' || !before.has('a.test > works');
  const s = fakeSession({ files, behaviour: beh, orderControl: 'files', collide: true });
  const res = await narrow(s, { target: 'v.test > victim', mode: 'victim', candidates: ['b.test > works', 'a.test > x', 'a.test > works'], budget: 40, nextSeed: seedStream(1) });
  assert.equal(res.status, 'found');
  assert.deepEqual(res.culprits, ['a.test > works']);
  assert.equal(res.confirmed, true);
});

test('[OZ-008] p1: an unrequested colliding test is itself the culprit', async () => {
  // Only a.test > works was requested ('works' collides with b.test's); b.test > works is the real polluter.
  const files = { 'a.test': ['works'], 'b.test': ['works'], 'v.test': ['victim'] };
  const beh = (id, before) => id !== 'v.test > victim' || !before.has('b.test > works');
  const s = fakeSession({ files, behaviour: beh, orderControl: 'files', collide: true });
  const res = await narrow(s, { target: 'v.test > victim', mode: 'victim', candidates: ['a.test > works', 'b.test > works'], budget: 40, nextSeed: seedStream(2) });
  assert.equal(res.status, 'found');
  assert.deepEqual(res.culprits, ['b.test > works']);
});

test('[OZ-008] p4b: confirmation contradicted -> inconclusive, never found', async () => {
  const s = fakeSession({ files: { 'a.test': ['p'], 'v.test': ['t'] }, behaviour: (id, b, n) => id !== 'v.test > t' || n !== 0 });
  const res = await narrow(s, { target: 'v.test > t', mode: 'victim', candidates: ['a.test > p'], nextSeed: seedStream(1) });
  assert.equal(res.status, 'inconclusive');
  assert.deepEqual(res.culprits, []);
  assert.match(res.note, /did not repeat/);
});

test('[OZ-008] p4d: ddmin cut short by the budget reports "budget", not a confirmed set', async () => {
  const T = 'v.test > t';
  const A = ['c0', 'c1', 'c2', 'c3'].map((x) => 'a.test > ' + x);
  const s = fakeSession({ files: { 'a.test': ['c0', 'c1', 'c2', 'c3'], 'v.test': ['t'] }, behaviour: (id, b) => id !== T || !(b.has('a.test > c0') && b.has('a.test > c2')) });
  const res = await narrow(s, { target: T, mode: 'victim', candidates: A, budget: 3, nextSeed: seedStream(1) });
  assert.equal(res.status, 'budget');
  assert.equal(res.confirmed, false);
  assert.deepEqual(res.culprits, []);
  assert.ok(res.probes <= 3, `probes ${res.probes}`);
});

test('[OZ-008] probes <= budget in every case (including confirmation runs)', async () => {
  const T = 'v.test > t';
  const names = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'];
  const C = names.map((x) => 'a.test > ' + x);
  const behaviours = {
    single: (id, b) => id !== T || !b.has('a.test > c5'),
    combo: (id, b) => id !== T || !(b.has('a.test > c0') && b.has('a.test > c7')),
    never: () => true,
    once: (id, b, n) => id !== T || n !== 0,
  };
  for (const [name, beh] of Object.entries(behaviours)) {
    for (let budget = 1; budget <= 14; budget++) {
      const s = fakeSession({ files: { 'a.test': names, 'v.test': ['t'] }, behaviour: beh });
      const res = await narrow(s, { target: T, mode: 'victim', candidates: C, budget, nextSeed: seedStream(1) });
      assert.ok(res.probes <= budget, `${name} budget=${budget}: probes=${res.probes}`);
      assert.ok(s.calls.length <= budget, `${name} budget=${budget}: runs=${s.calls.length}`);
    }
  }
});
