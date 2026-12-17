import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFixture } from '../helpers/fixture.js';
import { Session } from '../../src/core/session.js';
import { detect } from '../../src/core/detect.js';
import { go } from '../../src/runners/go.js';

function goVersion() {
  const r = spawnSync('go', ['version'], { encoding: 'utf8' });
  const m = r.status === 0 && /go(\d+)\.(\d+)/.exec(r.stdout);
  return m ? { major: Number(m[1]), minor: Number(m[2]) } : null;
}
const gv = goVersion();
const skip = !gv ? 'Go is not installed' : gv.major === 1 && gv.minor < 17 ? 'Go 1.17 or newer is needed' : false;

// The CLI picks runners from the RUNNERS registry (not touched here); the
// adapter object is driven through Session + detect, exactly as the CLI does.
async function analyse(dir, opts = {}) {
  const session = new Session({ cwd: dir, runner: go, extraArgs: opts.extraArgs || [] });
  try {
    await session.setup();
    const report = await detect(session, { seed: 42, shuffles: 12, ...opts });
    return { report, byId: new Map(report.tests.map((t) => [t.id, t])) };
  } finally {
    session.close();
  }
}

const P = 'example.com/goapp/';

test('[OZ-011] go: finds the polluter, the state-setter, the flip-flopper and the broken test', { skip }, async () => {
  const dir = copyFixture('go-app');
  const { report, byId: t } = await analyse(dir);
  assert.equal(report.runner.name, 'go');

  const victim = t.get(`${P}store::TestCacheStartsEmpty`);
  assert.equal(victim.category, 'victim', JSON.stringify(victim));
  assert.deepEqual(victim.investigation.culprits, [`${P}store::TestStoresItem`]);
  assert.equal(victim.investigation.confirmed, true);

  const brittle = t.get(`${P}settings::TestFormatsWithActiveLocale`);
  assert.equal(brittle.category, 'brittle', JSON.stringify(brittle));
  assert.deepEqual(brittle.investigation.culprits, [`${P}settings::TestSwitchesLocale`]);
  assert.equal(brittle.investigation.confirmed, true);

  assert.equal(t.get(`${P}flaky::TestSlowService`).category, 'nondeterministic');
  assert.equal(t.get(`${P}flaky::TestDividesBug`).category, 'broken');
  assert.equal(t.get(`${P}flaky::TestAdds`).category, 'stable');
  // Another package cannot be polluted: it runs in its own process.
  assert.equal(t.get(`${P}other::TestCacheCleanInOtherPackage`).category, 'stable');
  // Sub-tests are folded into their top-level test.
  assert.equal(t.get(`${P}store::TestSubtestsAreFine`).category, 'stable');
  assert.ok(![...t.keys()].some((id) => id.includes('TestSubtestsAreFine/')));
});

test('[OZ-011] go: a targeted run executes only the requested tests (-run) of the requested package', { skip }, async () => {
  const dir = copyFixture('go-app');
  const session = new Session({ cwd: dir, runner: go });
  try {
    await session.setup();
    await session.execute({ ids: null, seed: null }, 'baseline');
    const a = `${P}store::TestStoresItem`;
    const b = `${P}store::TestReportsSizeZeroOnBoot`;
    const r = await session.execute({ ids: [a, b], seed: null }, 'subset');
    assert.deepEqual(r.order, [a, b]);
    assert.equal(r.status.get(b), 'failed');
    assert.equal(r.status.size, 2);
    // A shuffled subset uses the seed: same seed, same order.
    const s1 = await session.execute({ ids: [a, b], seed: 7 }, 'shuffled');
    const s2 = await session.execute({ ids: [a, b], seed: 7 }, 'shuffled');
    assert.deepEqual(s1.order, s2.order);
  } finally {
    session.close();
  }
});

test('[OZ-011] go: a package that does not compile surfaces as a file error, not a clean run', { skip }, async () => {
  const dir = copyFixture('go-app');
  const fs = await import('node:fs');
  const path = await import('node:path');
  fs.writeFileSync(path.join(dir, 'other', 'broken_test.go'), 'package other\n\nfunc TestX(t *testing.T) {}\n');
  const session = new Session({ cwd: dir, runner: go });
  try {
    await session.setup();
    const r = await session.execute({ ids: null, seed: null }, 'baseline');
    assert.ok(r.fileErrors.some((e) => e.file === `${P}other`), JSON.stringify(r.fileErrors));
    assert.ok(r.counts.passed > 0);
  } finally {
    session.close();
  }
});
