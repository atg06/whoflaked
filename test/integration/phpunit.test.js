import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { copyFixture, ROOT } from '../helpers/fixture.js';
import { Session } from '../../src/core/session.js';
import { detect } from '../../src/core/detect.js';
import { phpunit } from '../../src/runners/phpunit.js';

const FIXTURE = path.join(ROOT, 'test', 'fixtures', 'phpunit-app');
const php = process.env.WHOFLAKED_PHP || 'php';
const hasPhp = spawnSync(php, ['-r', 'echo 1;'], { encoding: 'utf8' }).stdout === '1';
const hasPhpunit = hasPhp && fs.existsSync(path.join(FIXTURE, 'vendor', 'phpunit', 'phpunit')) && fs.existsSync(path.join(FIXTURE, 'vendor', 'autoload.php'));
const skipReal = hasPhpunit ? false : hasPhp
  ? 'PHPUnit is not installed: run `composer install` in test/fixtures/phpunit-app first'
  : 'PHP is not installed (set WHOFLAKED_PHP to its path)';
const skipPhp = hasPhp ? false : 'PHP is not installed (set WHOFLAKED_PHP to its path)';

/** Like copyFixture, plus the Composer vendor folder (linked, not copied). */
function copyPhpFixture() {
  const dir = copyFixture('phpunit-app');
  fs.rmSync(path.join(dir, 'vendor'), { recursive: true, force: true }); // copyFixture copied it
  fs.symlinkSync(fs.realpathSync.native(path.join(FIXTURE, 'vendor')), path.join(dir, 'vendor'), 'junction');
  return dir;
}

async function withSession(dir, extraArgs, fn) {
  const session = new Session({ cwd: dir, runner: phpunit, extraArgs, timeoutMs: 180000 });
  try {
    await session.setup();
    return await fn(session);
  } finally {
    session.close();
  }
}

const escapeRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const byId = (report) => new Map(report.tests.map((t) => [t.id, t]));
const ID = (file, cls, name) => `tests/${file}.php > ${cls} > ${name}`;

test('[OZ-011] phpunit: detect finds the polluter of a victim across files and inside a file', { skip: skipReal }, async () => {
  const dir = copyPhpFixture();
  const report = await withSession(dir, [], (s) => detect(s, { seed: 42, repeat: 3, shuffles: 5 }));
  const t = byId(report);

  const read = t.get(ID('DbReadTest', 'DbReadTest', 'testDbFileIsAbsentOnACleanCheckout'));
  assert.equal(read.category, 'victim');
  assert.deepEqual(read.investigation.culprits, [ID('DbWriteTest', 'DbWriteTest', 'testSeedsTheSharedDbFile')]);
  assert.equal(read.investigation.confirmed, true);

  const boot = t.get(ID('StateTest', 'StateTest', 'testReportsSizeZeroOnBoot'));
  assert.equal(boot.category, 'victim');
  assert.deepEqual(boot.investigation.culprits, [ID('StateTest', 'StateTest', 'testStoresAnItem')]);
  assert.equal(boot.investigation.confirmed, true);
});

test('[OZ-011] phpunit: needs-setup test, non-deterministic test, plain failure, data sets', { skip: skipReal }, async () => {
  const dir = copyPhpFixture();
  const report = await withSession(dir, [], (s) => detect(s, { seed: 42, repeat: 3, shuffles: 5 }));
  const t = byId(report);

  const brittle = t.get(ID('StateTest', 'StateTest', 'testFormatsWithTheActiveLocale'));
  assert.equal(brittle.category, 'brittle');
  assert.deepEqual(brittle.investigation.culprits, [ID('StateTest', 'StateTest', 'testSwitchesLocaleToTr')]);
  assert.equal(brittle.investigation.confirmed, true);

  assert.equal(t.get(ID('MathTest', 'MathTest', 'testTalksToASlowService')).category, 'nondeterministic');
  const broken = t.get(ID('MathTest', 'MathTest', 'testDividesNumbersBug'));
  assert.equal(broken.category, 'broken');
  assert.match(broken.error, /3/);
  assert.equal(t.get(ID('MathTest', 'MathTest', 'testAddsNumbers')).category, 'stable');
  assert.equal(t.get(ID('MathTest', 'MathTest', 'testMultipliesNumbers with data set "two by three"')).category, 'stable');
  // stopOnFailure="true" in phpunit.xml must not cut the run short.
  assert.ok(t.has(ID('StateTest', 'StateTest', 'testFormatsWithTheActiveLocale')));
});

test('[OZ-011] phpunit: an ordered subset runs exactly those tests, files in the given order', { skip: skipReal }, async () => {
  const dir = copyPhpFixture();
  await withSession(dir, [], async (s) => {
    await s.execute({ ids: null, seed: null }, 'baseline');
    const w = ID('DbWriteTest', 'DbWriteTest', 'testSeedsTheSharedDbFile');
    const r = ID('DbReadTest', 'DbReadTest', 'testDbFileIsAbsentOnACleanCheckout');
    const run = await s.execute({ ids: [w, r], seed: null }, 'probe');
    assert.deepEqual(run.order, [w, r]);
    assert.equal(run.status.get(r), 'failed');
    const alone = await s.execute({ ids: [r], seed: null }, 'probe');
    assert.deepEqual(alone.order, [r]);
    assert.equal(alone.status.get(r), 'passed');
    assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('.whoflaked-')), [], 'the launcher removes its configuration copy');
  });
});

test('[OZ-011] phpunit: --configuration after -- selects the project configuration', { skip: skipReal }, async () => {
  const dir = copyPhpFixture();
  await withSession(dir, ['--configuration', 'config/math-only.xml'], async (s) => {
    const full = await s.execute({ ids: null, seed: null }, 'baseline');
    assert.ok(full.order.length > 0 && full.order.every((id) => id.startsWith('tests/MathTest.php > ')), full.order.join('\n'));
    const seeded = await s.execute({ ids: null, seed: 3 }, 'shuffled');
    assert.deepEqual([...seeded.order].sort(), [...full.order].sort());
  });
});

test('[OZ-011] phpunit: a seed gives the same shuffled order twice', { skip: skipReal }, async () => {
  const dir = copyPhpFixture();
  await withSession(dir, [], async (s) => {
    const a = await s.execute({ ids: null, seed: 11 }, 'shuffled');
    const b = await s.execute({ ids: null, seed: 11 }, 'shuffled');
    assert.deepEqual(a.order, b.order);
    const base = await s.execute({ ids: null, seed: null }, 'baseline');
    assert.equal(new Set(a.order).size, base.order.length);
  });
});

test('[OZ-011] phpunit: missing install gives a clear error', { skip: skipPhp }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-nophpunit-'));
  fs.writeFileSync(path.join(dir, 'composer.json'), JSON.stringify({ 'require-dev': { 'phpunit/phpunit': '^11' } }));
  const session = new Session({ cwd: dir, runner: phpunit });
  try {
    await assert.rejects(() => session.setup(), /PHPUnit is not installed.*composer install/);
  } finally {
    session.close();
  }
});

// The launcher against a stand-in for PHPUnit's event API (test/fixtures/phpunit-stub):
// proves the parts that do not need the real thing (result lines, the configuration copy).
// It cannot prove that PHPUnit sends those events: the real-PHPUnit tests above do.
test('[OZ-011] phpunit launcher: result lines and configuration copy, against a stub of the PHPUnit event API', { skip: skipPhp }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-phpstub-'));
  fs.mkdirSync(path.join(dir, 'vendor', 'phpunit', 'phpunit'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'test', 'fixtures', 'phpunit-stub', 'autoload.php'), path.join(dir, 'vendor', 'autoload.php'));
  fs.writeFileSync(path.join(dir, 'phpunit.xml'), '<?xml version="1.0"?>\n<phpunit bootstrap="vendor/autoload.php" stopOnFailure="true" stopOnError="true" colors="true">\n  <testsuites><testsuite name="default"><directory>tests</directory></testsuite></testsuites>\n</phpunit>\n');
  const record = path.join(dir, 'record.json');
  process.env.STUB_RECORD = record;
  try {
    await withSession(dir, [], async (s) => {
      assert.equal(s.info.version, '10.5.99');
      const full = await s.execute({ ids: null, seed: null }, 'baseline');
      const rel = path.relative(fs.realpathSync.native(dir), '/proj/tests/StubTest.php').replaceAll('\\', '/');
      const f = (name) => `${rel} > Acme\\StubTest > ${name}`;
      assert.deepEqual([...full.status].map(([id, st]) => [id.split(' > ').pop(), st]), [
        ['testPass', 'passed'], ['testFail', 'failed'], ['testBoom', 'failed'], ['testSkip', 'skipped'],
        ['testData with data set "two by three"', 'passed'], ['testData with data set #2', 'passed'],
      ]);
      assert.equal(full.errors.get(f('testFail')), 'Failed asserting that 3.5 is identical to 3. (expected 3, received 3.5)');
      assert.equal(full.errors.get(f('testBoom')), 'BoomException: boom');
      assert.deepEqual(full.order.map((id) => id.split(' > ').pop()), ['testPass', 'testFail', 'testBoom', 'testData with data set "two by three"', 'testData with data set #2']);
      assert.equal(full.fileErrors.length, 1);
      assert.match(full.fileErrors[0].error, /setUpBeforeClass of Acme\\Missing failed: LogicException: cannot connect/);
      assert.equal(full.ended, true);
      // Full run: the copy of phpunit.xml has no stopOn* but keeps the rest and the suites.
      let rec = JSON.parse(fs.readFileSync(record, 'utf8'));
      assert.ok(rec.argv.includes('--order-by=defined'));
      assert.match(rec.config, /colors="true"/);
      // The copy lives outside the project, so the relative suite directory is now absolute.
      assert.match(rec.config, new RegExp(`<directory>${escapeRe(path.join(fs.realpathSync.native(dir), 'tests'))}</directory>`));
      assert.doesNotMatch(rec.config, /stopOn/);

      // Subset: the suites are replaced by the file list, in order.
      const meta = new Map([...s.ctx.meta]);
      meta.set('x', { file: '/proj/tests/Other.php', names: ['Other', 'testX'] });
      s.ctx.meta = meta;
      const ids = [...full.status.keys()].slice(0, 2);
      await s.execute({ ids: ['x', ...ids], seed: 8 }, 'probe');
      rec = JSON.parse(fs.readFileSync(record, 'utf8'));
      assert.deepEqual(rec.argv.filter((a) => a.startsWith('--order-by') || a.startsWith('--random')), ['--order-by=random', '--random-order-seed=8']);
      assert.ok(rec.argv.includes('--filter'));
      assert.match(rec.config, /<testsuites>\s*<testsuite name="whoflaked">\s*<file>\/proj\/tests\/Other\.php<\/file>\s*<file>\/proj\/tests\/StubTest\.php<\/file>\s*<\/testsuite>\s*<\/testsuites>/);
      assert.doesNotMatch(rec.config, /<directory>/);
      assert.ok(!rec.configPath.startsWith(fs.realpathSync.native(dir)), 'the configuration copy is not written into the project');
      assert.deepEqual(fs.readdirSync(dir).filter((f) => f.startsWith('.whoflaked-')), []);
    });
  } finally {
    delete process.env.STUB_RECORD;
  }
});

test('[OZ-011] phpunit launcher: kill -9 leaves the project folder clean; the copy sits in whoflaked temp with absolute paths', { skip: skipPhp }, async () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wf-phpkill-')));
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wf-phpkill-tmp-')));
  fs.mkdirSync(path.join(dir, 'vendor'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.copyFileSync(path.join(ROOT, 'test', 'fixtures', 'phpunit-stub', 'autoload.php'), path.join(dir, 'vendor', 'autoload.php'));
  fs.writeFileSync(path.join(dir, 'phpunit.xml'), '<?xml version="1.0"?>\n<phpunit bootstrap="tests/bootstrap.php" cacheDirectory=".phpunit.cache">\n  <testsuites><testsuite name="d"><directory suffix="Test.php">tests</directory><file>tests/Extra.php</file><exclude>tests/skip</exclude></testsuite></testsuites>\n  <source><include><directory>src</directory></include></source>\n</phpunit>\n');
  const record = path.join(dir, '..', path.basename(dir) + '-record.json');
  const before = fs.readdirSync(dir).sort();
  const child = spawn(php, [path.join(ROOT, 'src', 'runners', 'phpunit-runner.php')], {
    cwd: dir, stdio: 'ignore',
    env: { ...process.env, WHOFLAKED_AUTOLOAD: path.join(dir, 'vendor', 'autoload.php'), WHOFLAKED_BASE_CONFIG: path.join(dir, 'phpunit.xml'), WHOFLAKED_TMP: tmp, WHOFLAKED_OUT: path.join(tmp, 'o.jsonl'), STUB_RECORD: record, STUB_SLEEP: '30' },
  });
  try {
    const copy = path.join(tmp, `.whoflaked-${child.pid}.phpunit.xml`);
    for (let i = 0; i < 100 && !fs.existsSync(record); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(fs.existsSync(copy), 'the copy is in the temporary folder');
    const closed = new Promise((r) => child.on('close', r));
    child.kill('SIGKILL');
    await closed;
    assert.deepEqual(fs.readdirSync(dir).sort(), before, 'the project folder is exactly as before: no .whoflaked-* leftovers');
    const xml = fs.readFileSync(copy, 'utf8');
    assert.match(xml, new RegExp(`bootstrap="${escapeRe(path.join(dir, 'tests', 'bootstrap.php'))}"`));
    assert.match(xml, new RegExp(`cacheDirectory="${escapeRe(path.join(dir, '.phpunit.cache'))}"`));
    assert.match(xml, new RegExp(`<directory suffix="Test.php">${escapeRe(path.join(dir, 'tests'))}</directory>`));
    assert.match(xml, new RegExp(`<file>${escapeRe(path.join(dir, 'tests', 'Extra.php'))}</file>`));
    assert.match(xml, new RegExp(`<exclude>${escapeRe(path.join(dir, 'tests', 'skip'))}</exclude>`));
    assert.match(xml, new RegExp(`<directory>${escapeRe(path.join(dir, 'src'))}</directory>`));
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(record, { force: true });
  }
});
