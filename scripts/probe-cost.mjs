// How many runs does whoflaked need to find one polluter among N candidates?
// Simulated (no real test runner), so it measures the search, not your suite.
// Usage: node scripts/probe-cost.mjs
import { narrow } from '../src/core/narrow.js';
import { seedStream } from '../src/core/rng.js';
import { fakeSession } from '../test/helpers/fake.js';

for (const n of [10, 50, 200, 1000]) {
  const counts = [];
  for (let p = 0; p < n; p += Math.max(1, Math.floor(n / 10))) {
    const names = Array.from({ length: n }, (_, i) => `t${i}`);
    const s = fakeSession({
      files: { a: names, v: ['victim'] },
      behaviour: (id, before) => id !== 'v > victim' || !before.has(`a > t${p}`),
    });
    const r = await narrow(s, { target: 'v > victim', mode: 'victim', candidates: names.map((x) => `a > ${x}`), budget: 100, nextSeed: seedStream(1) });
    if (r.status !== 'found' || !r.confirmed) throw new Error(`n=${n} p=${p}: ${r.status}`);
    counts.push(r.probes);
  }
  console.log(`${String(n).padStart(5)} candidates: ${Math.min(...counts)}–${Math.max(...counts)} runs (reproduce + halving + 2 confirmations), culprit at 10 positions`);
}
