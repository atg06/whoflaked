// The three MCP tools. Each validates its arguments, runs the whoflaked CLI as a
// child process (so the MCP server and the command line can never disagree)
// and returns text plus structured JSON. Progress goes to stderr only.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RUNNERS } from '../runners/index.js';
import { detectResult, detectText, bisectResult, bisectText } from './summary.js';

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'whoflaked.js');
const RUNNER_NAMES = Object.keys(RUNNERS);

/** Thrown when the client cancelled the request: the server sends no response for it. */
export class CancelledError extends Error {}

function abortError(signal) {
  if (signal.reason === 'timeout') return new ToolError('Timed out (timeoutSeconds elapsed); the run was stopped.');
  return new CancelledError('cancelled');
}

/** A tool failure the client should see as `isError: true` (not a protocol error). */
export class ToolError extends Error {}

const props = {
  cwd: { type: 'string', description: 'Absolute path of the project folder (must exist).' },
  runner: { type: 'string', enum: RUNNER_NAMES, description: 'Test runner. Default: detected from the project.' },
  seed: { type: 'integer', minimum: 1, maximum: 2147483647, description: 'Seed for the shuffled runs; reuse it to reproduce a result.' },
  timeoutSeconds: { type: 'integer', minimum: 1, maximum: 86400, description: 'Stop the run after this many seconds and report a timeout. Default: no limit.' },
};

export const TOOLS = [
  {
    name: 'detect',
    description: 'Run the project\'s test suite several times (in order and shuffled), sort every unstable test into order-dependent / non-deterministic / always failing, and name the earlier test that causes each order-dependent failure, what it leaks and how to fix it. Can take minutes. Saves .whoflaked/report.json.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: props.cwd,
        runner: props.runner,
        repeat: { type: 'integer', minimum: 1, maximum: 50, description: 'Runs in the normal order (default 3).' },
        shuffles: { type: 'integer', minimum: 0, maximum: 100, description: 'Runs in shuffled orders (default 5).' },
        seed: props.seed,
        budget: { type: 'integer', minimum: 1, maximum: 1000, description: 'Max targeted runs per investigated test (default 40).' },
        timeoutSeconds: props.timeoutSeconds,
      },
      required: ['cwd'],
      additionalProperties: false,
    },
  },
  {
    name: 'bisect',
    description: 'Explain one test: does it depend on test order, and which earlier test is to blame? Returns a verdict (victim, brittle, nondeterministic, broken, stable, ...) and the culprit.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: props.cwd,
        test: { type: 'string', description: 'Full test id, or a part of it that matches exactly one test.' },
        runner: props.runner,
        seed: props.seed,
        timeoutSeconds: props.timeoutSeconds,
      },
      required: ['cwd', 'test'],
      additionalProperties: false,
    },
  },
  {
    name: 'last_report',
    description: 'Summarise the last saved detect report (.whoflaked/report.json) without running any tests.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: props.cwd,
        out: { type: 'string', description: 'Report folder, relative to cwd (default .whoflaked).' },
      },
      required: ['cwd'],
      additionalProperties: false,
    },
  },
];

function checkKeys(args, tool) {
  const allowed = new Set(Object.keys(TOOLS.find((t) => t.name === tool).inputSchema.properties));
  for (const k of Object.keys(args)) if (!allowed.has(k)) throw new ToolError(`Unknown argument "${k}" for ${tool}. Allowed: ${[...allowed].join(', ')}.`);
}

function str(args, name, { required = false } = {}) {
  const v = args[name];
  if (v === undefined || v === null) {
    if (required) throw new ToolError(`"${name}" is required.`);
    return undefined;
  }
  if (typeof v !== 'string' || v.trim() === '') throw new ToolError(`"${name}" must be a non-empty string.`);
  if (v.includes('\0')) throw new ToolError(`"${name}" must not contain NUL characters.`);
  return v;
}

function int(args, name, min, max) {
  const v = args[name];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new ToolError(`"${name}" must be a whole number between ${min} and ${max}.`);
  return v;
}

export function checkCwd(args) {
  const cwd = str(args, 'cwd', { required: true });
  if (!path.isAbsolute(cwd)) throw new ToolError(`"cwd" must be an absolute path, got "${cwd}".`);
  let st;
  try { st = fs.statSync(cwd); } catch { throw new ToolError(`No such folder: ${cwd}`); }
  if (!st.isDirectory()) throw new ToolError(`"cwd" is not a folder: ${cwd}`);
  return path.resolve(cwd);
}

function checkRunner(args) {
  const r = str(args, 'runner');
  if (r !== undefined && !RUNNER_NAMES.includes(r)) throw new ToolError(`Unknown runner "${r}". Choose one of: ${RUNNER_NAMES.join(', ')}.`);
  return r;
}

/** Run the CLI; stdout is parsed JSON, stderr is forwarded to `log` (never to stdout). */
function runCli(args, { cwd, log, signal, procs, bin = BIN }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal));
    const child = spawn(process.execPath, [bin, ...args], { cwd, env: { ...process.env, NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    procs.add(child);
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    let buf = '';
    child.stderr.setEncoding('utf8').on('data', (d) => {
      err = (err + d).slice(-8000);
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { log(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
    // SIGTERM: the whoflaked CLI kills its test-process tree and exits 130. SIGKILL is the fallback.
    signal?.addEventListener('abort', () => {
      child.kill('SIGTERM');
      const t = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, 5000);
      t.unref();
      child.once('close', () => clearTimeout(t));
    }, { once: true });
    child.on('error', (e) => { procs.delete(child); reject(new ToolError(`Could not start whoflaked: ${e.message}`)); });
    child.on('close', (code) => {
      procs.delete(child);
      if (buf) log(buf);
      if (signal?.aborted) return reject(abortError(signal));
      resolve({ code, out, err });
    });
  });
}

function cliFailure(r) {
  const msg = r.err.trim().split('\n').filter(Boolean).slice(-12).join('\n') || `whoflaked exited with code ${r.code}`;
  return new ToolError(msg);
}

const ok = (text, structured) => ({ content: [{ type: 'text', text }], structuredContent: structured });

export async function callTool(name, args, ctx) {
  if (args === undefined || args === null) args = {};
  if (typeof args !== 'object' || Array.isArray(args)) throw new ToolError('Arguments must be an object.');
  switch (name) {
    case 'detect': return withTimeout('detect', args, ctx, detectTool);
    case 'bisect': return withTimeout('bisect', args, ctx, bisectTool);
    case 'last_report': return lastReportTool(args);
    default: return null; // unknown tool: the server answers with a protocol error
  }
}

async function withTimeout(tool, args, ctx, fn) {
  checkKeys(args, tool);
  const secs = int(args, 'timeoutSeconds', 1, 86400);
  if (secs === undefined) return fn(args, ctx);
  const ac = new AbortController();
  const outer = ctx.signal;
  const onOuter = () => ac.abort(outer.reason);
  if (outer) { if (outer.aborted) ac.abort(outer.reason); else outer.addEventListener('abort', onOuter, { once: true }); }
  const timer = setTimeout(() => ac.abort('timeout'), secs * 1000);
  try { return await fn(args, { ...ctx, signal: ac.signal }); } finally { clearTimeout(timer); outer?.removeEventListener('abort', onOuter); }
}

function common(args) {
  const runner = checkRunner(args);
  const seed = int(args, 'seed', 1, 2147483647);
  return [...(runner ? ['--runner', runner] : []), ...(seed !== undefined ? ['--seed', String(seed)] : [])];
}

async function detectTool(args, ctx) {
  checkKeys(args, 'detect');
  const cwd = checkCwd(args);
  const repeat = int(args, 'repeat', 1, 50);
  const shuffles = int(args, 'shuffles', 0, 100);
  const budget = int(args, 'budget', 1, 1000);
  const argv = ['--cwd', cwd, '--json', '--fail-on', 'none', ...common(args)];
  if (repeat !== undefined) argv.push('--repeat', String(repeat));
  if (shuffles !== undefined) argv.push('--shuffles', String(shuffles));
  if (budget !== undefined) argv.push('--budget', String(budget));
  const r = await runCli(argv, { cwd, ...ctx });
  if (r.code !== 0 && r.code !== 1) throw cliFailure(r);
  let report;
  try { report = JSON.parse(r.out); } catch { throw new ToolError(`whoflaked produced no report.\n${r.err.trim().split('\n').slice(-5).join('\n')}`); }
  const res = detectResult(report);
  return ok(detectText(res), res);
}

async function bisectTool(args, ctx) {
  checkKeys(args, 'bisect');
  const cwd = checkCwd(args);
  const test = str(args, 'test', { required: true });
  if (test.length > 2000) throw new ToolError('"test" is too long.');
  const argv = ['bisect', `--test=${test}`, '--cwd', cwd, '--json', '--fail-on', 'none', ...common(args)];
  const r = await runCli(argv, { cwd, ...ctx });
  if (r.code !== 0 && r.code !== 1) throw cliFailure(r);
  let res;
  try { res = JSON.parse(r.out); } catch { throw new ToolError(`whoflaked produced no result.\n${r.err.trim().split('\n').slice(-5).join('\n')}`); }
  const out = bisectResult(res);
  return ok(bisectText(out), out);
}

async function lastReportTool(args) {
  checkKeys(args, 'last_report');
  const cwd = checkCwd(args);
  const outArg = str(args, 'out') || '.whoflaked';
  const dir = path.resolve(cwd, outArg);
  const rel = path.relative(cwd, dir);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new ToolError('"out" must stay inside cwd.');
  const file = path.join(dir, 'report.json');
  let report;
  try { report = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code === 'ENOENT') throw new ToolError(`No report at ${file}. Run the detect tool first.`);
    throw new ToolError(`Could not read ${file}: ${e.message}`);
  }
  if (!report || !Array.isArray(report.tests) || !report.totals) throw new ToolError(`${file} is not a whoflaked detect report.`);
  const res = { ...detectResult(report), generatedAt: report.generatedAt || null, file };
  return ok(`Report from ${res.generatedAt || 'unknown time'} (${file})\n${detectText(res)}`, res);
}
