import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pickRunner, RUNNER_LIST } from './runners/index.js';
import { Session, RunnerError } from './core/session.js';
import { detect } from './core/detect.js';
import { bisect } from './core/bisect.js';
import { renderDetect, renderBisect } from './report/terminal.js';
import { markdownDetect } from './report/markdown.js';
import { htmlDetect } from './report/html.js';
import { palette } from './util/color.js';
import { killAllActive } from './util/proc.js';
import { gitCommit, buildEntry, appendHistory, readHistory, loadBaseline, compareBaseline } from './core/history.js';
import { renderHistory, historyJson } from './report/history.js';
import { renderBaseline, markdownBaseline } from './report/baseline.js';
import { junitDetect } from './report/junit.js';

const PKG = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'));

const HELP = `whoflaked ${PKG.version} — find flaky tests and the test that broke them

Usage
  whoflaked [detect] [options] [-- <args for your test runner>]
  whoflaked bisect <test> [options]
  whoflaked bisect --test <test> [options]   (for test names that start with "-")
  whoflaked history [--json] [--limit <n>] [--out <dir>]
  whoflaked mcp

Commands
  detect           Run the suite several times, in order and shuffled, sort every
                   unstable test into order-dependent / non-deterministic /
                   always failing, and name the test that causes each
                   order-dependent failure. (default)
  bisect <test>    Explain one test: does it depend on test order, and which
                   earlier test is to blame? <test> is a full id or a unique part.
  history          Table of the last runs saved in <out>/history.jsonl and, for
                   every flaky test, how often and when it was seen.
  mcp              Start an MCP server on stdio (tools: detect, bisect, last_report)
                   so AI agents can call whoflaked. See docs/mcp.md.

Options
  --runner <name>          ${RUNNER_LIST} (default: detected)
                           (rspec and phpunit are experimental)
  --cwd <dir>              project folder (default: current folder)
  --repeat <n>             runs in the normal order (default 3)
  --shuffles <n>           runs in shuffled orders (default 5; bisect: tries up to 10)
  --seed <n>               seed for the shuffles, to reproduce a report
  --budget <n>             max targeted runs per investigated test (default 40)
  --max-investigations <n> order-dependent tests to trace to a culprit (default 10)
  --no-investigate         only classify, do not search for culprits
  --no-fingerprint         do not run the extra leak-fingerprint run for confirmed culprits
  --timeout <seconds>      give up on a single run after this long (default 600)
  --python <path>          Python interpreter for pytest (default: venv or PATH)
  --fail-on <what>         flaky (default) | order | any | new | none — what makes the exit code 1
                           (new: only tests that are flaky now and were not in --baseline)
  --baseline <report.json> compare with an earlier report: lists new and fixed flaky tests
  --junit <file>           also write JUnit XML (flaky tests as <flakyFailure>)
  --limit <n>              history: how many runs to list (default 10)
  --json                   print the full report as JSON on stdout
  --html [file]            also write a self-contained HTML report
  --out <dir>              where reports are saved (default .whoflaked)
  --no-save                do not write report files
  -q, --quiet              no progress output
  -v, --verbose            include fix hints in the terminal report
  -h, --help               show this help
  --version                show the version

Exit codes: 0 nothing found, 1 findings (see --fail-on), 2 usage or runner error.
Docs: ${PKG.homepage || 'https://github.com/atg06/whoflaked'}
`;

const FLAGS_WITH_VALUE = new Set(['--runner', '--cwd', '--repeat', '--shuffles', '--seed', '--budget', '--max-investigations', '--timeout', '--python', '--fail-on', '--out', '--baseline', '--junit', '--limit', '--test']);
const BOOL_FLAGS = new Set(['--json', '--no-save', '--no-investigate', '--no-fingerprint', '-q', '--quiet', '-v', '--verbose', '-h', '--help', '--version', '--html']);

export function parseArgs(argv) {
  const opts = { _: [], passthrough: [] };
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i];
    if (a === '--') { opts.passthrough = argv.slice(i + 1); break; }
    let inline = null;
    if (a.startsWith('--') && a.includes('=')) { inline = a.slice(a.indexOf('=') + 1); a = a.slice(0, a.indexOf('=')); }
    if (FLAGS_WITH_VALUE.has(a)) {
      const v = inline ?? argv[++i];
      if (inline === '') throw usage(`${a} needs a value.`);
      if (v === undefined || (inline === null && a !== '--test' && v.startsWith('-') && !/^-\d/.test(v))) throw usage(`${a} needs a value.`);
      opts[a.slice(2)] = v;
    } else if (a === '--html') {
      if (inline !== null) {
        if (inline === '') throw usage('--html needs a value when written as --html=<file>.');
        if (!/\.html?$/i.test(inline)) throw usage('--html expects a file ending in .html (for example --html=report.html).');
        opts.html = inline;
      }
      else if (argv[i + 1] && !argv[i + 1].startsWith('-') && /\.html?$/i.test(argv[i + 1])) opts.html = argv[++i];
      else if (looksLikeBadHtmlName(argv[i + 1], opts._)) throw usage('--html expects a file ending in .html (for example --html report.html).');
      else opts.html = true;
    } else if (BOOL_FLAGS.has(a)) {
      opts[a.replace(/^-+/, '')] = true;
    } else if (a.startsWith('-')) {
      throw usage(`Unknown option ${a}. See whoflaked --help.`);
    } else {
      opts._.push(a);
    }
  }
  return opts;
}

// `--html report` (no extension): a bare word right after --html that cannot be
// a command or the bisect test name is almost certainly a mistyped file name.
function looksLikeBadHtmlName(next, positionals) {
  if (next === undefined || next.startsWith('-') || /\s/.test(next)) return false;
  if (next === 'bisect' || next === 'detect') return false;
  if (positionals[0] === 'bisect' && positionals.length < 2) return false;
  return true;
}

/** Exit code of `bisect`, consistent with --fail-on. */
export function bisectExitCode(verdict, failOn = 'flaky') {
  const order = verdict === 'victim' || verdict === 'brittle';
  const hit = { flaky: order || verdict === 'nondeterministic', order, any: order || verdict === 'nondeterministic' || verdict === 'broken', none: false }[failOn];
  return hit ? 1 : 0;
}

/** Exit code of `detect`: findings per --fail-on, and files that could not be loaded count as a failure unless --fail-on none. */
export function detectExitCode(report, failOn = 'flaky') {
  const t = report.totals;
  const order = t.victim + t.brittle;
  const hit = { flaky: order + t.nondeterministic, order, any: order + t.nondeterministic + t.broken, new: report.baseline ? report.baseline.new.length : 0, none: 0 }[failOn];
  if (hit > 0) return 1;
  if (failOn !== 'none' && report.fileErrors && report.fileErrors.length) return 1;
  return 0;
}

/** mkdir -p; the report folder (and any `.whoflaked` folder) gets a `*` .gitignore. */
function ensureDir(dir, always = false) {
  fs.mkdirSync(dir, { recursive: true });
  if (always || path.basename(dir) === '.whoflaked') {
    const ig = path.join(dir, '.gitignore');
    if (!fs.existsSync(ig)) fs.writeFileSync(ig, '*\n');
  }
}

function usage(msg) {
  const e = new Error(msg);
  e.code = 'USAGE';
  return e;
}

function int(v, name, min = 0, max = Infinity) {
  if (v === undefined) return undefined;
  const n = v === '' ? NaN : Number(v);
  if (!Number.isInteger(n) || n < min || n > max) {
    const range = max !== Infinity ? ` between ${min} and ${max}` : min ? ` of at least ${min}` : '';
    throw usage(`${name} must be a whole number${range}.`);
  }
  return n;
}

export async function main(argv, { stdout = process.stdout, stderr = process.stderr, exit = (code) => process.exit(code) } = {}) {
  // Ctrl-C / kill: stop the running test process tree, clean up, exit 130.
  const live = { session: null };
  const onSignal = () => {
    killAllActive();
    try { live.session?.close(); } catch { /* best effort */ }
    exit(130);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    return await run(argv, { stdout, stderr, live });
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

async function run(argv, { stdout, stderr, live }) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    stderr.write(`whoflaked: ${err.message}\n`);
    return 2;
  }
  if (opts.help || opts.h) { stdout.write(HELP); return 0; }
  if (opts.version) { stdout.write(`${PKG.version}\n`); return 0; }

  const command = ['bisect', 'detect', 'history', 'mcp'].includes(opts._[0]) ? opts._.shift() : 'detect';
  if (command === 'mcp') {
    if (opts._.length) { stderr.write(`whoflaked: Unexpected argument "${opts._[0]}".\n`); return 2; }
    const { serve } = await import('./mcp/server.js');
    return serve({ stderr });
  }
  const c = palette(stderr);
  const quiet = opts.q || opts.quiet;
  let session;
  try {
    const cwd = path.resolve(opts.cwd || process.cwd());
    if (!fs.existsSync(cwd)) throw usage(`No such folder: ${cwd}`);
    if (command === 'detect' && opts._.length) throw usage(`Unexpected argument "${opts._[0]}". Pass runner arguments after --, e.g. whoflaked -- tests/unit`);
    if (opts.test !== undefined && command !== 'bisect') throw usage('--test is only for bisect.');
    if (command === 'bisect' && opts.test !== undefined) {
      if (opts._.length) throw usage('Give the test either as an argument or with --test, not both.');
      opts._.push(opts.test);
    }
    if (command === 'bisect' && opts._.length !== 1) throw usage('bisect needs exactly one test, e.g. whoflaked bisect "cache starts empty"');
    if (command === 'history') {
      if (opts._.length) throw usage(`Unexpected argument "${opts._[0]}".`);
      const limit = int(opts.limit, '--limit', 1) ?? 10;
      const records = readHistory(path.resolve(cwd, opts.out || '.whoflaked'));
      if (opts.json) stdout.write(JSON.stringify(historyJson(records, limit), null, 2) + '\n');
      else stdout.write(renderHistory(records, { stream: stdout, limit }));
      return 0;
    }
    const failOn = opts['fail-on'] || 'flaky';
    if (!['flaky', 'order', 'any', 'new', 'none'].includes(failOn)) throw usage('--fail-on must be flaky, order, any, new or none.');
    if (failOn === 'new' && command !== 'detect') throw usage('--fail-on new only works with detect.');
    if (failOn === 'new' && !opts.baseline) throw usage('--fail-on new needs --baseline <report.json>.');
    const baselineFile = opts.baseline ? path.resolve(cwd, opts.baseline) : null;
    const baseline = baselineFile ? loadBaseline(baselineFile) : null;

    int(opts.seed, '--seed', 1, 2147483647);
    const runner = pickRunner(cwd, opts.runner);
    const timeout = int(opts.timeout, '--timeout', 1);
    if (runner.experimental) stderr.write(`whoflaked: experimental: not yet verified against a real ${runner.label} install; please report issues\n`);
    session = new Session({
      cwd,
      runner,
      extraArgs: opts.passthrough,
      python: opts.python,
      timeoutMs: (timeout ?? 600) * 1000,
      onRun: quiet ? undefined : (r) => {
        const what = r.kind.length > 46 ? r.kind.slice(0, 45) + '…' : r.kind;
        const seed = r.seed != null ? c.dim(` seed ${r.seed}`) : '';
        stderr.write(`${c.dim(`  run ${String(r.index).padStart(2)}`)}  ${what.padEnd(46)} ${c.green(String(r.counts.passed).padStart(4) + ' passed')} ${r.counts.failed ? c.red(String(r.counts.failed).padStart(3) + ' failed') : c.dim('  0 failed')} ${c.dim((r.ms / 1000).toFixed(1) + 's')}${seed}\n`);
      },
    });
    live.session = session;
    const info = await session.setup();
    if (!quiet) stderr.write(`${c.bold('whoflaked')} ${c.dim('·')} ${runner.label} ${info.version}${info.python ? c.dim(` · ${info.python}`) : ''} ${c.dim('·')} ${cwd}\n`);

    const seed = int(opts.seed, '--seed', 1, 2147483647);
    const budget = int(opts.budget, '--budget', 1);

    if (command === 'bisect') {
      const res = await bisect(session, opts._[0], { shuffles: int(opts.shuffles, '--shuffles') ?? 10, seed, budget, fingerprint: !opts['no-fingerprint'] });
      if (opts.json) stdout.write(JSON.stringify({ version: PKG.version, ...res }, null, 2) + '\n');
      else stdout.write(renderBisect(res, { stream: stdout }));
      return bisectExitCode(res.verdict, failOn);
    }

    const report = await detect(session, {
      repeat: int(opts.repeat, '--repeat', 1) ?? 3,
      shuffles: int(opts.shuffles, '--shuffles') ?? 5,
      seed,
      budget,
      investigate: !opts['no-investigate'],
      fingerprint: !opts['no-fingerprint'],
      maxInvestigations: int(opts['max-investigations'], '--max-investigations') ?? 10,
    });
    if (baseline) report.baseline = compareBaseline(report, baseline, opts.baseline);
    const full = { version: PKG.version, generatedAt: new Date().toISOString(), cwd, ...report };

    if (opts.json) stdout.write(JSON.stringify(full, null, 2) + '\n');
    else {
      stdout.write(renderDetect(report, { stream: stdout, verbose: opts.v || opts.verbose }));
      if (report.baseline) stdout.write(renderBaseline(report.baseline, { stream: stdout }));
    }

    const md = markdownDetect(report) + (report.baseline ? '\n' + markdownBaseline(report.baseline) : '');
    const saved = [];
    if (!opts['no-save']) {
      const outDir = path.resolve(cwd, opts.out || '.whoflaked');
      ensureDir(outDir, true);
      fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(full, null, 2));
      fs.writeFileSync(path.join(outDir, 'report.md'), md);
      saved.push(path.relative(cwd, path.join(outDir, 'report.md')) || 'report.md');
      try {
        appendHistory(outDir, buildEntry(report, { commit: gitCommit(cwd), version: PKG.version, at: full.generatedAt }));
        saved.push(path.relative(cwd, path.join(outDir, 'history.jsonl')));
      } catch { /* history is a convenience; never fail the run for it */ }
    }
    if (opts.junit) {
      const jf = path.resolve(cwd, opts.junit);
      ensureDir(path.dirname(jf));
      fs.writeFileSync(jf, junitDetect(full));
      saved.push(path.relative(cwd, jf));
    }
    if (opts.html) {
      const file = opts.html === true ? path.resolve(cwd, opts.out || '.whoflaked', 'report.html') : path.resolve(cwd, opts.html);
      ensureDir(path.dirname(file), opts.html === true);
      fs.writeFileSync(file, htmlDetect(report));
      saved.push(path.relative(cwd, file));
    }
    if (process.env.GITHUB_STEP_SUMMARY) {
      try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n'); } catch { /* not fatal */ }
    }
    if (saved.length && !quiet && !opts.json) stderr.write(c.dim(`Saved ${saved.join(', ')}\n`));

    return detectExitCode(report, failOn);
  } catch (err) {
    if (err.code === 'USAGE') stderr.write(`whoflaked: ${err.message}\n`);
    else if (err instanceof RunnerError) {
      stderr.write(`\n${c.red('whoflaked:')} ${err.message}\n`);
      if (err.detail) stderr.write(c.dim(err.detail.split('\n').map((l) => '  ' + l).join('\n')) + '\n');
    } else if (['NO_MATCH', 'AMBIGUOUS', 'ARG_TOO_LONG'].includes(err.code) || !err.stack) {
      stderr.write(`whoflaked: ${err.message}\n`);
    } else {
      stderr.write(`whoflaked: ${err.message}\n`);
      if (process.env.WHOFLAKED_DEBUG) stderr.write(err.stack + '\n');
    }
    return 2;
  } finally {
    if (session) session.close();
  }
}
