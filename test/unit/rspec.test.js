import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { rspec, stripOwnOptions, parseExampleId, exampleArgs, rspecVersion, rspecCandidates } from '../../src/runners/rspec.js';

const ctx = (extraArgs = []) => ({ cwd: '/proj', extraArgs, meta: new Map(), rspecCmd: ['ruby', '-S', 'rspec'] });
const opt = (args, name) => args[args.indexOf(name) + 1];

test('[OZ-011] rspec: adapter declares whole-file order control and global scope', () => {
  assert.equal(rspec.name, 'rspec');
  assert.equal(rspec.candidateScope, 'all');
  assert.equal(rspec.orderControl, 'files');
  assert.equal(rspec.canShuffle, true);
});

test('[OZ-011] rspec: full run uses our formatter and --order defined; a seed becomes --order rand:<seed>', () => {
  const plain = rspec.command(ctx(), { ids: null, seed: null });
  assert.equal(plain.cmd, 'ruby');
  assert.deepEqual(plain.args.slice(0, 2), ['-S', 'rspec']);
  assert.ok(opt(plain.args, '--require').endsWith('whoflaked_rspec.rb'));
  assert.equal(path.basename(opt(plain.args, '--require')), 'whoflaked_rspec.rb');
  assert.equal(opt(plain.args, '--format'), 'WhoflakedFormatter');
  assert.equal(opt(plain.args, '--order'), 'defined');
  const shuffled = rspec.command(ctx(), { ids: null, seed: 4242 });
  assert.equal(opt(shuffled.args, '--order'), 'rand:4242');
});

test('[OZ-011] rspec: user --order/--seed/--fail-fast are dropped, other options and paths kept on full runs', () => {
  const { args } = rspec.command(ctx(['--order', 'random', '--seed=7', '--fail-fast', '--tag', 'fast', 'spec/models']), { ids: null, seed: 1 });
  assert.equal(args.filter((a) => a === '--order').length, 1);
  assert.ok(!args.includes('random') && !args.includes('--seed=7') && !args.includes('--fail-fast'));
  assert.ok(args.includes('--tag') && args.includes('fast') && args.includes('spec/models'));
});

test('[OZ-011] rspec: a subset passes example ids, one argument per file in first-seen order, no path filters', () => {
  const ids = ['spec/b_spec.rb[1:2]', 'spec/a_spec.rb[1:1]', 'spec/b_spec.rb[1:3]', 'spec/b_spec.rb[1:2]', 'spec/c_spec.rb[2:1:1]'];
  const { args } = rspec.command(ctx(['--tag', 'fast', 'spec/models']), { ids, seed: null });
  assert.deepEqual(args.slice(-3), ['spec/b_spec.rb[1:2,1:3]', 'spec/a_spec.rb[1:1]', 'spec/c_spec.rb[2:1:1]']);
  assert.ok(!args.includes('spec/models'));
  assert.equal(opt(args, '--order'), 'defined');
  const seeded = rspec.command(ctx(), { ids, seed: 5 });
  assert.equal(opt(seeded.args, '--order'), 'rand:5');
});

test('[OZ-011] rspec: normalize keeps the example id and resolves the file against the project', () => {
  const t = rspec.normalize({ cwd: '/proj' }, { id: 'spec/a_spec.rb[1:2]', file: 'spec/a_spec.rb', description: 'A does b' });
  assert.deepEqual(t, { id: 'spec/a_spec.rb[1:2]', file: path.resolve('/proj', 'spec/a_spec.rb'), names: ['A does b'] });
});

test('[OZ-011] rspec: helpers parse ids, versions and ways to start rspec', () => {
  assert.deepEqual(parseExampleId('spec/a_spec.rb[1:2:3]'), { file: 'spec/a_spec.rb', scoped: '1:2:3' });
  assert.equal(parseExampleId('spec/a_spec.rb'), null);
  assert.deepEqual(exampleArgs(['x[1:1]', 'x[1:2]']), ['x[1:1,1:2]']);
  assert.equal(rspecVersion('RSpec 3.13\n  - rspec-core 3.13.2\n  - rspec-support 3.13.1'), '3.13.2');
  assert.equal(rspecVersion('command not found'), null);
  assert.deepEqual(stripOwnOptions(['--order=rand', '-f', 'doc', '--seed', '3']), ['-f', 'doc']);
  assert.deepEqual(rspecCandidates('/nonexistent-dir')[0], ['ruby', '-S', 'rspec']);
  assert.deepEqual(rspecCandidates('/nonexistent-dir', 'bin/rspec'), [['bin/rspec']]);
});
