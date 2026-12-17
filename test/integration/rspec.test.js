import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFixture } from '../helpers/fixture.js';
import { Session } from '../../src/core/session.js';
import { detect } from '../../src/core/detect.js';
import { rspec } from '../../src/runners/rspec.js';

function hasRspec() {
  for (const cmd of [['ruby', ['-S', 'rspec', '--version']], ['rspec', ['--version']]]) {
    const r = spawnSync(cmd[0], cmd[1], { encoding: 'utf8' });
    if (r.status === 0 && /rspec-core\s+3\./.test(r.stdout)) return true;
  }
  return false;
}
const skip = hasRspec() ? false : 'RSpec 3 is not installed (gem install rspec)';

// Adapter driven directly through Session + detect (the RUNNERS registry is not edited yet).
async function analyse(dir, opts = {}) {
  const session = new Session({ cwd: dir, runner: rspec });
  try {
    await session.setup();
    const report = await detect(session, { seed: 42, shuffles: 12, ...opts });
    return { report, byId: new Map(report.tests.map((t) => [t.id, t])) };
  } finally {
    session.close();
  }
}

test('[OZ-011] rspec: finds polluter (same file and cross-file), state-setter, flip-flopper and broken example', { skip }, async () => {
  const dir = copyFixture('rspec-app');
  const { report, byId: t } = await analyse(dir);
  assert.equal(report.runner.name, 'rspec');

  const same = t.get('spec/state_spec.rb[1:1]'); // cache starts empty
  assert.equal(same.category, 'victim', JSON.stringify(same));
  assert.deepEqual(same.investigation.culprits, ['spec/state_spec.rb[1:2]']);
  assert.equal(same.investigation.confirmed, true);

  const cross = t.get('spec/user_spec.rb[1:1]'); // clean in another file
  assert.equal(cross.category, 'victim', JSON.stringify(cross));
  assert.deepEqual(cross.investigation.culprits, ['spec/state_spec.rb[1:2]']);
  assert.equal(cross.investigation.confirmed, true);

  const brittle = t.get('spec/state_spec.rb[2:2]'); // formats with active locale
  assert.equal(brittle.category, 'brittle', JSON.stringify(brittle));
  assert.deepEqual(brittle.investigation.culprits, ['spec/state_spec.rb[2:1]']);

  assert.equal(t.get('spec/math_spec.rb[1:5]').category, 'nondeterministic'); // slow service
  assert.equal(t.get('spec/math_spec.rb[1:2]').category, 'broken');
  assert.equal(t.get('spec/math_spec.rb[1:1]').category, 'stable');
  assert.equal(t.get('spec/math_spec.rb[1:3]').category, 'stable');
  assert.equal(t.get('spec/math_spec.rb[1:6]').category, 'skipped');
});

test('[OZ-011] rspec: a targeted run executes only the requested example ids, in definition order', { skip }, async () => {
  const dir = copyFixture('rspec-app');
  const session = new Session({ cwd: dir, runner: rspec });
  try {
    await session.setup();
    await session.execute({ ids: null, seed: null }, 'baseline');
    const a = 'spec/state_spec.rb[1:2]';
    const b = 'spec/user_spec.rb[1:1]';
    const r = await session.execute({ ids: [a, b], seed: null }, 'subset');
    assert.deepEqual(r.order, [a, b]);
    assert.equal(r.status.get(b), 'failed');
    assert.equal(r.status.size, 2);
    const s1 = await session.execute({ ids: [a, 'spec/state_spec.rb[1:3]'], seed: 7 }, 'shuffled');
    const s2 = await session.execute({ ids: [a, 'spec/state_spec.rb[1:3]'], seed: 7 }, 'shuffled');
    assert.deepEqual(s1.order, s2.order);
  } finally {
    session.close();
  }
});
