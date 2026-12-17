import fs from 'node:fs';
import path from 'node:path';
import { RUNNER_DIR, jsTestId, exactNamesPattern, readJson, assertArgLength, fitsArgs } from './common.js';
import { run } from '../util/proc.js';

export const PHP_LAUNCHER = path.join(RUNNER_DIR, 'phpunit-runner.php');

// PHPUnit options that take a value, written as a separate token or as --opt=value.
const VALUE_OPTS = new Set([
  '-c', '--configuration', '--bootstrap', '--include-path', '-d', '--cache-directory', '--order-by', '--random-order-seed',
  '--filter', '--testsuite', '--exclude-testsuite', '--group', '--exclude-group', '--covers', '--uses', '--test-suffix',
  '--default-time-limit', '--extension', '--colors',
]);
// Options that would change which tests run, in what order, or where output goes.
const SELECTION_OPTS = new Set([
  '-c', '--configuration', '--no-configuration', '--order-by', '--random-order-seed', '--filter', '--testsuite', '--exclude-testsuite',
  '--group', '--exclude-group', '--covers', '--uses', '--test-suffix', '--list-groups', '--list-suites', '--list-tests', '--list-tests-xml',
  '--list-test-files', '--list-extensions', '--generate-configuration', '--migrate-configuration', '--check-version', '--version', '--help',
]);
const dropSubsetOpt = (name) => SELECTION_OPTS.has(name) || /^--(log-|coverage-|testdox|stop-on-)/.test(name) || name === '--coverage-text';

function splitOpt(token) {
  const eq = token.indexOf('=');
  return eq < 0 ? [token, false] : [token.slice(0, eq), true];
}

/**
 * Walk PHPUnit arguments. Keeps options (and the separate value of the ones
 * that take one) unless `drop(name)` says otherwise; positionals (test paths)
 * are always dropped, they would override the file list whoflaked builds.
 */
export function filterPhpunitArgs(extraArgs = [], drop = () => false, { keepPositionals = false } = {}) {
  const kept = [];
  for (let i = 0; i < extraArgs.length; i++) {
    const a = extraArgs[i];
    if (!a.startsWith('-')) {
      if (keepPositionals) kept.push(a);
      continue;
    }
    const [name, hasValue] = splitOpt(a);
    const takesSeparateValue = VALUE_OPTS.has(name) && !hasValue && i + 1 < extraArgs.length && (name === '-d' || !extraArgs[i + 1].startsWith('-'));
    if (!drop(name)) {
      kept.push(a);
      if (takesSeparateValue) kept.push(extraArgs[i + 1]);
    }
    if (takesSeparateValue) i++;
  }
  return kept;
}

/** The configuration file PHPUnit would use: -c/--configuration, else phpunit.xml, phpunit.dist.xml, phpunit.xml.dist. */
export function findPhpunitConfig(cwd, extraArgs = []) {
  for (let i = 0; i < extraArgs.length; i++) {
    const [name, hasValue] = splitOpt(extraArgs[i]);
    if (name === '-c' || name === '--configuration') {
      const v = hasValue ? extraArgs[i].slice(extraArgs[i].indexOf('=') + 1) : extraArgs[i + 1];
      if (v) {
        const p = path.resolve(cwd, v);
        // A directory means phpunit.xml(.dist) inside it.
        const dir = fs.existsSync(p) && fs.statSync(p).isDirectory() ? p : null;
        return dir ? firstExisting(dir) : p;
      }
    }
  }
  return firstExisting(cwd);
}

function firstExisting(dir) {
  for (const f of ['phpunit.xml', 'phpunit.dist.xml', 'phpunit.xml.dist']) {
    const p = path.join(dir, f);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const STALE_RE = /^\.whoflaked-(\d+)\.phpunit\.xml$/;

/**
 * Older versions wrote the configuration copy into the project and a SIGKILL
 * left it there. Remove such leftovers (only this exact name, only if the
 * process that made it is gone). Returns the removed file names. Never throws.
 */
export function sweepStalePhpunitConfigs(cwd) {
  const removed = [];
  let names = [];
  try { names = fs.readdirSync(cwd); } catch { return removed; }
  for (const f of names) {
    const m = STALE_RE.exec(f);
    if (!m) continue;
    let alive = false;
    try { process.kill(Number(m[1]), 0); alive = true; } catch (err) { alive = err.code === 'EPERM'; }
    if (alive) continue;
    try { fs.rmSync(path.join(cwd, f), { force: true }); removed.push(f); } catch { /* best effort */ }
  }
  return removed;
}

function vendorDir(cwd) {
  const cj = readJson(path.join(cwd, 'composer.json'));
  const custom = cj && cj.config && cj.config['vendor-dir'];
  return path.resolve(cwd, custom || 'vendor');
}

export const phpunit = {
  name: 'phpunit',
  label: 'PHPUnit',
  experimental: true,
  // One PHP process runs every test class, so static properties, files and
  // databases leak across files: a polluter can live in any earlier file.
  candidateScope: 'all',
  // The launcher (phpunit-runner.php) hands PHPUnit a copy of the XML
  // configuration listing exactly the files to run, in order. Inside a file
  // PHPUnit keeps definition order (--order-by=defined).
  orderControl: 'files',
  // --order-by=random --random-order-seed=<seed>
  canShuffle: true,

  async setup(ctx) {
    const php = process.env.WHOFLAKED_PHP || 'php';
    let phpVersion;
    try {
      const r = await run(php, ['-r', 'echo PHP_VERSION;'], { cwd: ctx.cwd, timeoutMs: 30000 });
      if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
      phpVersion = r.stdout.trim();
    } catch (err) {
      throw new Error(`Could not run PHP (${php}): ${err.code || err.message}. Put php on PATH, or set WHOFLAKED_PHP to its path.`);
    }
    const vendor = vendorDir(ctx.cwd);
    const autoload = path.join(vendor, 'autoload.php');
    if (!fs.existsSync(path.join(vendor, 'phpunit', 'phpunit')) || !fs.existsSync(autoload)) {
      throw new Error(`PHPUnit is not installed in this project (${path.join(vendor, 'phpunit', 'phpunit')} not found). Run "composer install" first.`);
    }
    ctx.phpExe = php;
    ctx.phpAutoload = autoload;
    const env = { ...process.env, WHOFLAKED_AUTOLOAD: autoload };
    const ver = await run(php, [PHP_LAUNCHER, '--version'], { cwd: ctx.cwd, env, timeoutMs: 60000 });
    const m = /PHPUnit (\d+)\.(\d+)(?:\.(\d+))?\S*/.exec(ver.stdout);
    if (!m) throw new Error(`Could not read the PHPUnit version:\n${(ver.stderr || ver.stdout).trim().split('\n').slice(-5).join('\n')}`);
    if (Number(m[1]) < 10) throw new Error(`whoflaked needs PHPUnit 10 or newer; this project has ${m[0].replace('PHPUnit ', '')}.`);
    // Only pass options this PHPUnit knows (their names moved a little between 10, 11 and 12).
    const help = await run(php, [PHP_LAUNCHER, '--help'], { cwd: ctx.cwd, env, timeoutMs: 60000 });
    ctx.phpOpts = new Set(help.stdout.match(/--[a-z][a-z-]*/g) || []);
    return { version: m[0].replace('PHPUnit ', ''), python: `PHP ${phpVersion}` };
  },

  command(ctx, plan, tmp) {
    // Leftovers of an earlier, killed run (or of an older whoflaked) are removed before the next run starts.
    sweepStalePhpunitConfigs(ctx.cwd);
    const has = (opt) => !ctx.phpOpts || ctx.phpOpts.has(opt);
    const env = { WHOFLAKED_AUTOLOAD: ctx.phpAutoload || '', WHOFLAKED_TMP: tmp };
    const quiet = ['--no-progress', '--do-not-cache-result', '--no-coverage', '--colors=never'].filter((o) => has(o.split('=')[0]));
    const userArgs = ctx.extraArgs || [];
    // The launcher runs PHPUnit with a copy of the configuration (no stopOnFailure...), so it gets the original's path.
    const base = userArgs.includes('--no-configuration') ? null : findPhpunitConfig(ctx.cwd, userArgs);
    if (base) env.WHOFLAKED_BASE_CONFIG = base;
    const dropConfigOpt = (name) => name === '-c' || name === '--configuration';
    let args;
    if (plan.ids) {
      const metas = plan.ids.map((id) => ctx.meta.get(id)).filter(Boolean);
      const files = [...new Set(metas.map((m) => m.file))];
      const orderFile = path.join(tmp, 'file-order.json');
      fs.writeFileSync(orderFile, JSON.stringify(files));
      env.WHOFLAKED_FILE_ORDER = orderFile;
      args = [...quiet, ...filterPhpunitArgs(userArgs, dropSubsetOpt)];
      // Exact names: PHPUnit matches --filter against "Class::method with data set ...".
      // If the pattern would not fit on a command line, the files alone select the tests.
      const filter = ['--filter', `/${exactNamesPattern(metas.map((m) => m.names), '::')}/`];
      const seedArgs = plan.seed != null ? ['--order-by=random', `--random-order-seed=${plan.seed}`] : ['--order-by=defined'];
      if (fitsArgs([PHP_LAUNCHER, ...args, ...seedArgs, ...filter])) args.push(...filter);
      args.push(...seedArgs);
    } else {
      const dropOrder = (name) => name === '--order-by' || name === '--random-order-seed';
      const explicitOrder = userArgs.some((a) => splitOpt(a)[0] === '--order-by');
      const dropFull = (name) => (plan.seed != null && dropOrder(name)) || (base && dropConfigOpt(name));
      args = [...quiet, ...filterPhpunitArgs(userArgs, dropFull, { keepPositionals: true })];
      if (plan.seed != null) args.push('--order-by=random', `--random-order-seed=${plan.seed}`);
      // A configuration that says executionOrder="random" would make the "normal" order change on every run.
      else if (!explicitOrder) args.push('--order-by=defined');
    }
    if (plan.seed != null) env.WHOFLAKED_SEED = String(plan.seed);
    const full = [PHP_LAUNCHER, ...args];
    assertArgLength(full, 'PHPUnit');
    return { cmd: ctx.phpExe || process.env.WHOFLAKED_PHP || 'php', args: full, env };
  },

  normalize(ctx, rec) {
    return { id: jsTestId(ctx.cwd, rec.file, rec.names), file: rec.file, names: rec.names };
  },
};
