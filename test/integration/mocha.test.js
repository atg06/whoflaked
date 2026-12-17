import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { copyFixture, hasNodeModules } from '../helpers/fixture.js';
import { Session } from '../../src/core/session.js';
import { detect } from '../../src/core/detect.js';
import { mocha } from '../../src/runners/mocha.js';

const skip = hasNodeModules('mocha-app', 'mocha') ? false : 'run `npm install` in test/fixtures/mocha-app first';

async function runDetect(dir, extraArgs = [], opts = {}) {
  const session = new Session({ cwd: dir, runner: mocha, extraArgs, timeoutMs: 120000 });
  try {
    await session.setup();
    const report = await detect(session, { seed: 42, repeat: 3, shuffles: 5, ...opts });
    return { report, session };
  } finally {
    session.close();
  }
}

function tests(report) {
  return new Map(report.tests.map((t) => [t.id, t]));
}

test('[OZ-011] mocha: detect finds the polluter of a victim across files and inside a file', { skip }, async () => {
  const dir = copyFixture('mocha-app');
  const { report } = await runDetect(dir);
  const t = tests(report);
  const s = 'test/state.test.js > ';

  const read = t.get('test/db-read.test.js > db read > db file is absent on a clean checkout');
  assert.equal(read.category, 'victim');
  assert.deepEqual(read.investigation.culprits, ['test/db-write.test.js > db write > seeds the shared db file']);
  assert.equal(read.investigation.confirmed, true);

  const boot = t.get(s + 'cache > reports size zero on boot');
  assert.equal(boot.category, 'victim');
  assert.deepEqual(boot.investigation.culprits, [s + 'cache > stores an item']);
  assert.equal(boot.investigation.confirmed, true);
});

test('[OZ-011] mocha: needs-setup test, non-deterministic test and plain failure', { skip }, async () => {
  const dir = copyFixture('mocha-app');
  const { report } = await runDetect(dir);
  const t = tests(report);
  const s = 'test/state.test.js > ';

  const brittle = t.get(s + 'settings > formats with the active locale');
  assert.equal(brittle.category, 'brittle');
  assert.deepEqual(brittle.investigation.culprits, [s + 'settings > switches locale to tr']);
  assert.equal(brittle.investigation.confirmed, true);

  assert.equal(t.get('test/math.test.js > math > talks to a slow service').category, 'nondeterministic');
  const broken = t.get('test/math.test.js > math > divides numbers (bug)');
  assert.equal(broken.category, 'broken');
  assert.match(broken.error, /expected 3, received 3\.5/);
  assert.equal(t.get('test/math.test.js > math > adds numbers').category, 'stable');
});

test('[OZ-011] mocha: a seed gives the same shuffled order twice, and a different seed another one', { skip }, async () => {
  const dir = copyFixture('mocha-app');
  const session = new Session({ cwd: dir, runner: mocha, timeoutMs: 120000 });
  try {
    await session.setup();
    const a = await session.execute({ ids: null, seed: 11 }, 'shuffled');
    const b = await session.execute({ ids: null, seed: 11 }, 'shuffled');
    const base = await session.execute({ ids: null, seed: null }, 'baseline');
    assert.deepEqual(a.order, b.order);
    assert.equal(new Set(a.order).size, base.order.length, 'a shuffle must not lose or repeat tests');
    const others = [];
    for (const seed of [12, 13, 14]) others.push((await session.execute({ ids: null, seed }, 'shuffled')).order.join('|'));
    assert.ok([a.order.join('|'), ...others].some((o) => o !== base.order.join('|')), 'some seed must change the order');
    // Files stay together, whatever the seed: no file is split by another.
    const fileOf = (id) => id.split(' > ')[0];
    const seen = [];
    for (const id of a.order) if (seen[seen.length - 1] !== fileOf(id)) seen.push(fileOf(id));
    assert.equal(seen.length, new Set(seen).size);
  } finally {
    session.close();
  }
});

test('[OZ-011] mocha: an ordered subset runs exactly those tests, in that order, even if .mocharc "spec" names more files', { skip }, async () => {
  const dir = copyFixture('mocha-app');
  const session = new Session({ cwd: dir, runner: mocha, timeoutMs: 120000 });
  try {
    await session.setup();
    await session.execute({ ids: null, seed: null }, 'baseline');
    const w = 'test/db-write.test.js > db write > seeds the shared db file';
    const r = 'test/db-read.test.js > db read > db file is absent on a clean checkout';
    const run = await session.execute({ ids: [w, r], seed: null }, 'probe');
    assert.deepEqual(run.order, [w, r]);
    assert.equal(run.status.get(r), 'failed');
    assert.match(run.errors.get(r), /false|true|equal/i);
    const alone = await session.execute({ ids: [r], seed: null }, 'probe');
    assert.deepEqual(alone.order, [r]);
    assert.equal(alone.status.get(r), 'passed');
  } finally {
    session.close();
  }
});

test('[OZ-011] mocha: --config after -- picks the project config in full and in targeted runs', { skip }, async () => {
  const dir = copyFixture('mocha-app');
  const session = new Session({ cwd: dir, runner: mocha, extraArgs: ['--config', 'config/math-only.mocharc.cjs'], timeoutMs: 120000 });
  try {
    await session.setup();
    const full = await session.execute({ ids: null, seed: null }, 'baseline');
    assert.ok(full.order.length > 0 && full.order.every((id) => id.startsWith('test/math.test.js > ')), full.order.join('\n'));
    const [first, second] = full.order;
    const sub = await session.execute({ ids: [second, first], seed: null }, 'probe');
    // Inside one file Mocha keeps definition order (orderControl is 'files').
    assert.deepEqual([...sub.order].sort(), [first, second].sort());
    const shuffled = await session.execute({ ids: null, seed: 5 }, 'shuffled');
    assert.deepEqual([...shuffled.order].sort(), [...full.order].sort());
  } finally {
    session.close();
  }
});

test('[OZ-011] mocha: .mocharc "spec" is used by default (no config needed)', { skip }, async () => {
  const dir = copyFixture('mocha-app');
  const { report } = await runDetect(dir, [], { repeat: 1, shuffles: 0, investigate: false });
  assert.ok(report.tests.some((t) => t.id.startsWith('test/state.test.js > ')));
  assert.ok(report.tests.some((t) => t.id.startsWith('test/db-read.test.js > ')));
});

test('[OZ-011] mocha: missing install gives a clear error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-nomocha-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ devDependencies: { mocha: '^11' } }));
  const session = new Session({ cwd: dir, runner: mocha });
  try {
    await assert.rejects(() => session.setup(), /Mocha is not installed/);
  } finally {
    session.close();
  }
});
