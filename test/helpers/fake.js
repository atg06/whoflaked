// A simulated test runner for exercising whoflaked's logic without spawning
// real processes. Tests are defined in files; `behaviour(id, ranBefore)`
// decides the outcome from the set of tests that ran earlier in the run.
import { mulberry32 } from '../../src/core/rng.js';

export function fakeSession({ files, behaviour, orderControl = 'exact', candidateScope = 'all', canShuffle = true, collide = false, throwOn = null }) {
  const all = [];
  const meta = new Map();
  for (const [file, names] of Object.entries(files)) {
    for (const n of names) {
      const id = `${file} > ${n}`;
      all.push(id);
      meta.set(id, { file, names: [n] });
    }
  }
  const defIndex = new Map(all.map((id, i) => [id, i]));
  const session = {
    runner: { name: 'fake', label: 'Fake', orderControl, candidateScope, canShuffle },
    info: { version: '0.0.0' },
    runs: [],
    duplicates: new Set(),
    calls: [],
    meta: (id) => meta.get(id),
    sameFile: (a, b) => meta.get(a)?.file === meta.get(b)?.file,
    definedBefore: (a, b) => defIndex.get(a) < defIndex.get(b),
    async execute(plan, kind) {
      if (throwOn) throwOn(plan, session.calls.length);
      // collide: emulate Jest/Vitest `-t <names>` + file list. Every test in a
      // listed file whose name matches a requested name runs, requested or not.
      if (collide && plan.ids && orderControl !== 'exact') {
        const nameOf = (id) => meta.get(id).names[0];
        const names = new Set(plan.ids.map(nameOf));
        const fileOrder = [...new Set(plan.ids.map((id) => meta.get(id).file))];
        const ids = fileOrder.flatMap((f) => all.filter((id) => meta.get(id).file === f && names.has(nameOf(id))));
        plan = { ...plan, ids };
      }
      const index = session.runs.length + 1;
      let order;
      if (!plan.ids) {
        order = [...all];
        if (plan.seed != null) shuffle(order, plan.seed);
      } else if (orderControl === 'exact') {
        order = [...plan.ids];
      } else {
        // Files in requested order ('files') or definition order ('none'),
        // tests inside a file in definition order unless shuffled.
        const wanted = new Set(plan.ids);
        const fileOrder = orderControl === 'files'
          ? [...new Set(plan.ids.map((id) => meta.get(id).file))]
          : Object.keys(files).filter((f) => plan.ids.some((id) => meta.get(id).file === f));
        order = [];
        for (const f of fileOrder) {
          const inFile = all.filter((id) => meta.get(id).file === f && wanted.has(id));
          if (plan.seed != null) shuffle(inFile, plan.seed);
          order.push(...inFile);
        }
      }
      const status = new Map();
      const ran = [];
      for (const id of order) {
        status.set(id, behaviour(id, new Set(ran), session.runs.length) ? 'passed' : 'failed');
        ran.push(id);
      }
      const counts = { passed: 0, failed: 0, skipped: 0 };
      for (const s of status.values()) counts[s]++;
      const r = { index, kind, seed: plan.seed ?? null, requested: plan.ids ? plan.ids.length : null, order, status, errors: new Map(), fileErrors: [], counts };
      session.runs.push({ index, kind, seed: r.seed, requested: r.requested, ...counts, ms: 1 });
      session.calls.push(plan);
      return r;
    },
  };
  return session;
}

function shuffle(arr, seed) {
  const rnd = mulberry32(seed);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}
