import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { phpunit, PHP_LAUNCHER, filterPhpunitArgs, findPhpunitConfig, sweepStalePhpunitConfigs } from '../../src/runners/phpunit.js';
import { jsTestId, MAX_ARG_CHARS, argsLength } from '../../src/runners/common.js';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wf-phpunit-unit-'));

function ctxFor(cwd, tests, extraArgs = []) {
  const meta = new Map();
  const ids = [];
  for (const [file, ...names] of tests) {
    const id = jsTestId(cwd, file, names);
    meta.set(id, { file, names });
    ids.push(id);
  }
  return { ctx: { cwd, extraArgs, meta, phpExe: 'php', phpAutoload: path.join(cwd, 'vendor', 'autoload.php') }, ids };
}
const dashed = (args, name) => args.filter((a) => a === name || a.startsWith(`${name}=`));

test('[OZ-011] phpunit: adapter shape', () => {
  assert.equal(phpunit.name, 'phpunit');
  assert.equal(phpunit.candidateScope, 'all');
  assert.equal(phpunit.orderControl, 'files');
  assert.equal(phpunit.canShuffle, true);
  assert.ok(fs.existsSync(PHP_LAUNCHER));
});

test('[OZ-011] phpunit: a full run goes through the launcher in defined order, with the user arguments', () => {
  const cwd = tmpDir();
  const { ctx } = ctxFor(cwd, [], ['--testdox', 'tests/Unit']);
  const { cmd, args, env } = phpunit.command(ctx, { ids: null, seed: null }, tmpDir());
  assert.equal(cmd, 'php');
  assert.equal(args[0], PHP_LAUNCHER);
  assert.ok(args.includes('--order-by=defined'));
  assert.ok(args.includes('--testdox') && args.includes('tests/Unit'), 'positional test paths are kept for full runs');
  assert.equal(env.WHOFLAKED_AUTOLOAD, ctx.phpAutoload);
  assert.equal(env.WHOFLAKED_FILE_ORDER, undefined);
  assert.equal(env.WHOFLAKED_BASE_CONFIG, undefined);
});

test('[OZ-011] phpunit: a user --order-by is respected in the normal order, replaced by a seed', () => {
  const { ctx } = ctxFor(tmpDir(), [], ['--order-by=reverse', '--random-order-seed', '5']);
  const plain = phpunit.command(ctx, { ids: null, seed: null }, tmpDir()).args;
  assert.deepEqual(dashed(plain, '--order-by'), ['--order-by=reverse']);
  const seeded = phpunit.command(ctx, { ids: null, seed: 99 }, tmpDir());
  assert.deepEqual(dashed(seeded.args, '--order-by'), ['--order-by=random']);
  assert.deepEqual(dashed(seeded.args, '--random-order-seed'), ['--random-order-seed=99']);
  assert.ok(!seeded.args.includes('5'));
  assert.equal(seeded.env.WHOFLAKED_SEED, '99');
});

test('[OZ-011] phpunit: the project configuration is found and handed to the launcher (phpunit.xml first, then the dist files, -c wins)', () => {
  const cwd = tmpDir();
  assert.equal(findPhpunitConfig(cwd, []), null);
  fs.writeFileSync(path.join(cwd, 'phpunit.xml.dist'), '<phpunit/>');
  assert.equal(findPhpunitConfig(cwd, []), path.join(cwd, 'phpunit.xml.dist'));
  fs.writeFileSync(path.join(cwd, 'phpunit.xml'), '<phpunit/>');
  assert.equal(findPhpunitConfig(cwd, []), path.join(cwd, 'phpunit.xml'));
  fs.mkdirSync(path.join(cwd, 'ci'));
  fs.writeFileSync(path.join(cwd, 'ci', 'phpunit.xml'), '<phpunit/>');
  assert.equal(findPhpunitConfig(cwd, ['-c', 'ci/phpunit.xml']), path.join(cwd, 'ci', 'phpunit.xml'));
  assert.equal(findPhpunitConfig(cwd, ['--configuration=ci/phpunit.xml']), path.join(cwd, 'ci', 'phpunit.xml'));
  assert.equal(findPhpunitConfig(cwd, ['--configuration', 'ci']), path.join(cwd, 'ci', 'phpunit.xml'));

  const { ctx } = ctxFor(cwd, [], ['--configuration', 'ci/phpunit.xml', '--testdox']);
  const full = phpunit.command(ctx, { ids: null, seed: null }, tmpDir());
  assert.equal(full.env.WHOFLAKED_BASE_CONFIG, path.join(cwd, 'ci', 'phpunit.xml'));
  assert.ok(!full.args.includes('--configuration') && !full.args.includes('ci/phpunit.xml'), 'the launcher adds the copy of the configuration itself');
  const none = phpunit.command({ ...ctx, extraArgs: ['--no-configuration'] }, { ids: null, seed: null }, tmpDir());
  assert.equal(none.env.WHOFLAKED_BASE_CONFIG, undefined);
});

test('[OZ-011] phpunit: an ordered subset gives the launcher the files in order and an exact --filter', () => {
  const cwd = tmpDir();
  const { ctx, ids } = ctxFor(cwd, [
    [path.join(cwd, 'tests/BTest.php'), 'App\\Tests\\BTest', 'testSum'],
    [path.join(cwd, 'tests/ATest.php'), 'App\\Tests\\ATest', 'testProducts with data set "two by three"'],
    [path.join(cwd, 'tests/ATest.php'), 'App\\Tests\\ATest', 'testPlain'],
    [path.join(cwd, 'tests/BTest.php'), 'App\\Tests\\BTest', 'testWith.dot'],
  ], ['--filter', 'foo', '--testsuite', 'unit', '--group=slow', '--stop-on-failure', '--log-junit', 'out.xml', '--coverage-text', 'tests/Some', '-d', 'memory_limit=-1', '--strict-coverage']);
  const tmp = tmpDir();
  const { args, env } = phpunit.command(ctx, { ids, seed: null }, tmp);
  assert.deepEqual(JSON.parse(fs.readFileSync(env.WHOFLAKED_FILE_ORDER, 'utf8')), [path.join(cwd, 'tests/BTest.php'), path.join(cwd, 'tests/ATest.php')]);
  assert.ok(args.includes('--order-by=defined'));
  for (const gone of ['foo', '--testsuite', 'unit', '--group=slow', '--stop-on-failure', '--log-junit', 'out.xml', '--coverage-text', 'tests/Some']) {
    assert.ok(!args.includes(gone), `${gone} must not survive`);
  }
  assert.ok(args.includes('--strict-coverage'));
  assert.ok(args.includes('-d') && args.includes('memory_limit=-1'));
  assert.equal(dashed(args, '--filter').length, 1, 'only whoflaked\'s own --filter');
  const pattern = args[args.indexOf('--filter') + 1];
  assert.match(pattern, /^\/\^\(\?:.*\)\$\/$/);
  const re = new RegExp(pattern.slice(1, -1).replace(/\\\//g, '/'));
  // PHPUnit matches "Class::method" (+ " with data set ..." for provider tests).
  assert.ok(re.test('App\\Tests\\BTest::testSum'));
  assert.ok(re.test('App\\Tests\\ATest::testProducts with data set "two by three"'));
  assert.ok(re.test('App\\Tests\\ATest::testPlain'));
  assert.ok(re.test('App\\Tests\\BTest::testWith.dot'));
  assert.ok(!re.test('App\\Tests\\BTest::testWithXdot'), 'dots are escaped');
  assert.ok(!re.test('App\\Tests\\ATest::testPlainer'), 'anchored');
  assert.ok(!re.test('App\\Tests\\ATest::testProducts with data set "four by four"'));
});

test('[OZ-011] phpunit: a seeded subset shuffles with PHPUnit\'s own seed', () => {
  const cwd = tmpDir();
  const { ctx, ids } = ctxFor(cwd, [[path.join(cwd, 'tests/ATest.php'), 'ATest', 'testA']]);
  const { args, env } = phpunit.command(ctx, { ids, seed: 31 }, tmpDir());
  assert.ok(args.includes('--order-by=random') && args.includes('--random-order-seed=31'));
  assert.ok(!args.includes('--order-by=defined'));
  assert.equal(env.WHOFLAKED_SEED, '31');
});

test('[OZ-011] phpunit: 1000 long-named tests: --filter is dropped, whole files run, the command line fits', () => {
  const cwd = tmpDir();
  const rows = [];
  for (let i = 0; i < 1000; i++) rows.push([path.join(cwd, `tests/Group${i % 20}/Feature${i % 20}Test.php`), `App\\Tests\\Group${i % 20}\\Feature${i % 20}Test`, `testAVeryLongTestNameNumber${i}${'X'.repeat(60)}`]);
  const { ctx, ids } = ctxFor(cwd, rows);
  const { args } = phpunit.command(ctx, { ids, seed: 1 }, tmpDir());
  assert.ok(!args.includes('--filter'));
  assert.ok(argsLength(args) <= MAX_ARG_CHARS, String(argsLength(args)));
  assert.ok(phpunit.command(ctx, { ids: ids.slice(0, 3), seed: 1 }, tmpDir()).args.includes('--filter'));
});

test('[OZ-011] phpunit: options PHPUnit does not list in --help are not passed', () => {
  const { ctx } = ctxFor(tmpDir(), []);
  const all = phpunit.command({ ...ctx, phpOpts: new Set(['--no-progress', '--do-not-cache-result', '--no-coverage', '--colors']) }, { ids: null, seed: null }, tmpDir()).args;
  for (const o of ['--no-progress', '--do-not-cache-result', '--no-coverage', '--colors=never']) assert.ok(all.includes(o), o);
  const few = phpunit.command({ ...ctx, phpOpts: new Set(['--no-progress']) }, { ids: null, seed: null }, tmpDir()).args;
  assert.ok(few.includes('--no-progress') && !few.includes('--no-coverage') && !few.includes('--do-not-cache-result'));
});

test('[OZ-011] phpunit: filterPhpunitArgs keeps options and their values, drops paths', () => {
  const drop = (n) => n === '--filter';
  assert.deepEqual(filterPhpunitArgs(['--bootstrap', 'b.php', 'tests/A.php', '--filter', 'x', '--testdox'], drop), ['--bootstrap', 'b.php', '--testdox']);
  assert.deepEqual(filterPhpunitArgs(['--filter=x', '--bootstrap=b.php'], drop), ['--bootstrap=b.php']);
  assert.deepEqual(filterPhpunitArgs(['--testdox', 'tests/A.php'], drop, { keepPositionals: true }), ['--testdox', 'tests/A.php']);
});

test('[OZ-011] phpunit: normalize builds ids like the other runners', () => {
  const cwd = path.join(os.tmpdir(), 'proj');
  const t = phpunit.normalize({ cwd }, { file: path.join(cwd, 'tests', 'ATest.php'), names: ['App\\ATest', 'testA with data set "a > b"'] });
  assert.equal(t.id, 'tests/ATest.php > App\\ATest > testA with data set "a \\> b"');
});

test('[OZ-011] phpunit: setup explains a missing PHP, a missing vendor folder', async () => {
  const dir = tmpDir();
  const old = process.env.WHOFLAKED_PHP;
  try {
    process.env.WHOFLAKED_PHP = path.join(dir, 'no-such-php');
    await assert.rejects(() => phpunit.setup({ cwd: dir }), /Could not run PHP/);
    delete process.env.WHOFLAKED_PHP;
    // Fine without PHP too: only the message differs, so accept either.
    await assert.rejects(() => phpunit.setup({ cwd: dir }), /PHPUnit is not installed|Could not run PHP/);
  } finally {
    if (old === undefined) delete process.env.WHOFLAKED_PHP; else process.env.WHOFLAKED_PHP = old;
  }
});

test('[OZ-011] phpunit: the launcher gets whoflaked\'s temp folder for its configuration copy, and command() sweeps stale project leftovers', () => {
  const cwd = tmpDir();
  const tmp = tmpDir();
  fs.writeFileSync(path.join(cwd, 'phpunit.xml'), '<phpunit/>');
  // A killed run of an older whoflaked: dead pid (a finished child), plus files that must stay.
  const dead = spawnSync(process.execPath, ['-e', '']).pid;
  const stale = `.whoflaked-${dead}.phpunit.xml`;
  fs.writeFileSync(path.join(cwd, stale), '<phpunit/>');
  fs.writeFileSync(path.join(cwd, '.whoflaked-abc.phpunit.xml'), 'x');
  fs.writeFileSync(path.join(cwd, 'my.whoflaked-1.phpunit.xml'), 'x');
  const live = `.whoflaked-${process.pid}.phpunit.xml`;
  fs.writeFileSync(path.join(cwd, live), 'x');
  const { env } = phpunit.command({ cwd, extraArgs: [], meta: new Map(), phpAutoload: '/a/autoload.php' }, { ids: null, seed: null }, tmp);
  assert.equal(env.WHOFLAKED_TMP, tmp);
  assert.deepEqual(fs.readdirSync(cwd).sort(), ['.whoflaked-abc.phpunit.xml', live, 'my.whoflaked-1.phpunit.xml', 'phpunit.xml'].sort());
  assert.deepEqual(sweepStalePhpunitConfigs(path.join(cwd, 'nope')), []);
});
