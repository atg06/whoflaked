import test from 'node:test';
import assert from 'node:assert/strict';
import { wilson, pct } from '../../src/core/stats.js';
import { mulberry32, seedStream } from '../../src/core/rng.js';

const near = (a, b, eps = 1e-3) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

test('[OZ-001] wilson interval matches published values', () => {
  // Reference values from the Wilson score formula, z = 1.96.
  const [l1, h1] = wilson(0, 10);
  near(l1, 0); near(h1, 0.2775);
  const [l2, h2] = wilson(5, 10);
  near(l2, 0.2366); near(h2, 0.7634);
  const [l3, h3] = wilson(10, 10);
  near(l3, 0.7225); near(h3, 1);
});

test('[OZ-001] wilson handles zero runs', () => {
  assert.deepEqual(wilson(0, 0), [0, 1]);
});

test('[OZ-001] pct rounds', () => {
  assert.equal(pct(0.2222), '22%');
});

test('[OZ-001] rng is deterministic per seed', () => {
  const a = mulberry32(42); const b = mulberry32(42);
  for (let i = 0; i < 5; i++) assert.equal(a(), b());
  const s1 = seedStream(7); const s2 = seedStream(7);
  assert.equal(s1(), s2());
  const s = seedStream(7)();
  assert.ok(Number.isInteger(s) && s > 0 && s <= 2_000_000_000);
});
