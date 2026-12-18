import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run as runProcess } from '../util/proc.js';
import { snapshotTree, diffTree } from './fingerprint.js';

export class RunnerError extends Error {
  constructor(message, detail, { timedOut = false } = {}) {
    super(message);
    this.name = 'RunnerError';
    this.detail = detail;
    this.timedOut = timedOut;
  }
}

function tail(text, lines = 40) {
  const all = text.trimEnd().split(/\r?\n/);
  return all.slice(-lines).join('\n');
}

/**
 * One whoflaked session against one project: owns the temp folder, knows
 * every test id seen so far, and turns a plan ({ ids?, seed? }) into a run.
 */
export class Session {
  constructor({ cwd, runner, extraArgs = [], python, timeoutMs = 10 * 60 * 1000, onRun } = {}) {
    this.runner = runner;
    // Test runners report real paths. A symlinked (macOS /var) or 8.3 short
    // (Windows RUNNER~1) cwd would make every relative test id wrong.
    this.ctx = { cwd: fs.realpathSync.native(cwd), extraArgs, python, meta: new Map() };
    this.timeoutMs = timeoutMs;
    this.onRun = onRun || (() => {});
    this.runs = [];
    this.tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'whoflaked-')));
    this.duplicates = new Set();
    this.defaultIndex = null; // id -> position in the first full run in the normal order
  }

  async setup() {
    this.info = await this.runner.setup(this.ctx);
    return this.info;
  }

  close() {
    try {
      fs.rmSync(this.tmp, { recursive: true, force: true });
    } catch {
      /* temp cleanup is best effort */
    }
  }

  meta(id) {
    return this.ctx.meta.get(id);
  }

  sameFile(a, b) {
    const ma = this.meta(a);
    const mb = this.meta(b);
    return Boolean(ma && mb && path.resolve(ma.file) === path.resolve(mb.file));
  }

  /** True when `a` comes before `b` in the normal order (definition order for Jest/Vitest). */
  definedBefore(a, b) {
    if (!this.defaultIndex) return false;
    const ia = this.defaultIndex.get(a);
    const ib = this.defaultIndex.get(b);
    return ia !== undefined && ib !== undefined && ia < ib;
  }

  /** @param {{ids?: string[]|null, seed?: number|null}} plan @param {string} kind */
  async execute(plan, kind) {
    const index = this.runs.length + 1;
    const dir = fs.mkdtempSync(path.join(this.tmp, `run${index}-`));
    const out = path.join(dir, 'results.jsonl');
    const { cmd, args, env } = this.runner.command(this.ctx, plan, dir);
    const fullEnv = { ...process.env, ...env, WHOFLAKED_OUT: out };
    // Leak fingerprint run: the runner (plugin, setup file or reporter) writes
    // what changed to this file; runners that cannot, are measured from outside.
    const fpFile = plan.fingerprint ? path.join(dir, 'fingerprint.jsonl') : null;
    if (fpFile) fullEnv.WHOFLAKED_FP = fpFile;
    const fpRoot = this.ctx.pyRoot || this.ctx.cwd;
    const treeBefore = fpFile && this.runner.fingerprint === 'external' ? snapshotTree(fpRoot) : null;
    let proc;
    try {
      proc = await runProcess(cmd, args, { cwd: this.ctx.cwd, env: fullEnv, timeoutMs: this.timeoutMs });
    } catch (err) {
      throw new RunnerError(`Could not start ${this.runner.label}: ${err.message}`, `${cmd} ${args.join(' ')}`);
    }
    const lines = fs.existsSync(out) ? fs.readFileSync(out, 'utf8').split('\n').filter(Boolean) : [];
    const result = {
      index,
      kind,
      seed: plan.seed ?? null,
      requested: plan.ids ? plan.ids.length : null,
      order: [],
      status: new Map(),
      errors: new Map(),
      fileErrors: [],
      missing: [],
      ended: false,
      exitCode: proc.code,
      timedOut: proc.timedOut,
      ms: proc.ms,
    };
    for (const line of lines) {
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      if (rec.kind === 'start' && rec.rootdir) this.ctx.pyRoot = rec.rootdir;
      else if (rec.kind === 'end') result.ended = true;
      else if (rec.kind === 'file-error' || rec.kind === 'run-error') result.fileErrors.push(rec);
      else if (rec.kind === 'missing') result.missing.push(rec.id);
      else if (rec.kind === 'test') {
        const t = this.runner.normalize(this.ctx, rec);
        if (result.status.has(t.id)) {
          // The same id twice in one run: merge, and never let a broken copy hide.
          this.duplicates.add(t.id);
          const prev = result.status.get(t.id);
          if (rec.status === 'failed' && prev !== 'failed') {
            result.status.set(t.id, 'failed');
            if (rec.error) result.errors.set(t.id, rec.error);
            if (prev === 'skipped') result.order.push(t.id);
          } else if (prev === 'skipped' && rec.status === 'passed') {
            result.status.set(t.id, 'passed');
            result.order.push(t.id);
          } else if (prev === 'failed' && rec.error && !result.errors.has(t.id)) {
            result.errors.set(t.id, rec.error);
          }
          continue;
        }
        if (!this.ctx.meta.has(t.id)) this.ctx.meta.set(t.id, { file: t.file, names: t.names });
        result.status.set(t.id, rec.status);
        if (rec.error) result.errors.set(t.id, rec.error);
        if (rec.status !== 'skipped') result.order.push(t.id);
      }
    }
    if (!this.defaultIndex && !plan.ids && plan.seed == null) {
      this.defaultIndex = new Map(result.order.map((id, i) => [id, i]));
    }
    if (fpFile) {
      if (treeBefore) result.fingerprint = diffTree(treeBefore, snapshotTree(fpRoot));
      else if (fs.existsSync(fpFile)) result.fingerprint = fs.readFileSync(fpFile, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
    }
    const counts = { passed: 0, failed: 0, skipped: 0 };
    for (const s of result.status.values()) counts[s] = (counts[s] || 0) + 1;
    result.counts = counts;
    this.runs.push({ index, kind, seed: result.seed, requested: result.requested, ...counts, ms: proc.ms, exitCode: proc.code, timedOut: proc.timedOut });
    this.onRun(result);

    if (proc.timedOut) {
      throw new RunnerError(`${this.runner.label} did not finish within ${Math.round(this.timeoutMs / 1000)} s (run ${index}). Raise --timeout or narrow the suite.`, tail(proc.stdout + proc.stderr), { timedOut: true });
    }
    if (!result.ended && result.status.size === 0) {
      throw new RunnerError(
        `${this.runner.label} exited with code ${proc.code} before running any test (run ${index}).`,
        `$ ${[cmd, ...args].map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}\n${tail(proc.stdout + '\n' + proc.stderr)}`,
      );
    }
    // A full run that executed nothing is not a result: do not report a clean suite.
    if (!plan.ids && counts.passed + counts.failed === 0) {
      const first = result.fileErrors[0];
      const why = first
        ? `First error${first.file ? ` (${first.file})` : ''}: ${firstLine(first.error ?? first.message)}`
        : 'no tests ran';
      throw new RunnerError(
        `${this.runner.label} ran no tests (run ${index}); ${why}.`,
        `$ ${[cmd, ...args].map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}\n${tail(proc.stdout + '\n' + proc.stderr)}`,
      );
    }
    return result;
  }
}

function firstLine(x) {
  return String(x ?? 'unknown error').trim().split(/\r?\n/)[0];
}
