import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { suggestFix } from '../report/suggest.js';
import { redactValue, redactName, redactText, isSensitiveName, HIDDEN } from './redact.js';

const js = createRequire(import.meta.url)('../runners/fingerprint-js.cjs');

const MAX_CHANGES = 30;
const MAX_VALUE = 80;

/** What each runner can see, for the report. */
const COVERS = {
  'pytest-plugin': ['module variables', 'environment', 'working directory', 'files'],
  'jest-setup': ['module exports (CommonJS)', 'environment', 'working directory', 'files'],
  'jest-reporter': ['working directory', 'files'],
  'external-fs': ['files'],
};

const clip = (v) => js.short(v == null ? '' : v, MAX_VALUE);

/** Clamp lengths, never keep an environment value, run every value through the one redactor (core/redact.js). */
export function sanitizeChanges(changes = []) {
  const out = [];
  for (const c of changes) {
    if (!c || typeof c !== 'object') continue;
    if (c.kind === 'var') {
      const hide = isSensitiveName(String(c.name));
      const val = (v) => (hide ? HIDDEN : clip(redactValue(c.name, v == null ? '' : v)));
      out.push({ kind: 'var', name: clip(redactName(c.name)), before: val(c.before), after: val(c.after), ...(c.test ? { test: c.test } : {}) });
    } else if (c.kind === 'env') {
      out.push({ kind: 'env', name: clip(c.name), change: ['set', 'changed', 'unset'].includes(c.change) ? c.change : 'changed', ...(c.test ? { test: c.test } : {}) });
    } else if (c.kind === 'cwd') {
      out.push({ kind: 'cwd', before: clip(redactText(c.before ?? '', { entropy: false })), after: clip(redactText(c.after ?? '', { entropy: false })), ...(c.test ? { test: c.test } : {}) });
    } else if (c.kind === 'file') {
      out.push({ kind: 'file', change: ['created', 'deleted', 'modified'].includes(c.change) ? c.change : 'modified', name: js.short(c.name, 120), ...(c.test ? { test: c.test } : {}) });
    }
  }
  return out;
}

/** One report line for a change. */
export function describeChange(c) {
  switch (c.kind) {
    case 'var': return `changed: ${c.name}  ${c.before} → ${c.after}`;
    case 'env': return `env ${c.change}: ${c.name}`;
    case 'cwd': return `cwd: ${c.before} → ${c.after}`;
    case 'file': return `${c.change} file: ${c.name}`;
    default: return '';
  }
}

/** Lines to print for a leak (terminal, markdown, html share this). */
export function leakLines(leak) {
  if (!leak || !leak.changes || !leak.changes.length) return [];
  const tests = new Set(leak.changes.map((c) => c.test).filter(Boolean));
  const short = (id) => id.split(/ > |::/).pop();
  return leak.changes.map((c) => describeChange(c) + (tests.size > 1 && c.test ? `   (by ${short(c.test)})` : ''));
}

function readRecords(file) {
  if (!file || !fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* partial line */ }
  }
  return out;
}

/** Map a fingerprint record to the id of one of the wanted tests. */
function recordId(session, rec, wanted) {
  if (rec.id) return wanted.includes(rec.id) ? rec.id : null;
  const file = rec.file && path.resolve(rec.file);
  for (const id of wanted) {
    const m = session.meta(id);
    if (!m || !file || path.resolve(m.file) !== file) continue;
    if (rec.names ? rec.names.join('\u0000') === m.names.join('\u0000') : rec.name === m.names.join(' ')) return id;
  }
  return null;
}

/** Order for the extra run: the same arrangement the culprit search used. */
function arrange(session, culprits, target) {
  const runner = session.runner;
  if (runner.orderControl === 'exact') return [...culprits, target];
  const same = (id) => session.sameFile(id, target);
  return [...culprits.filter((id) => !same(id)), ...culprits.filter(same), target];
}

/**
 * One extra run of the confirmed culprit(s) + target in fingerprint mode:
 * what did the culprit change? Never throws; returns a `leak` object.
 */
export async function measureLeak(session, { target, culprits }) {
  // The same culprit set found for several victims is measured once.
  const cache = (session.leakCache ||= new Map());
  const key = culprits.join('\n');
  if (!cache.has(key)) cache.set(key, measureLeakOnce(session, { target, culprits }));
  return cache.get(key);
}

async function measureLeakOnce(session, { target, culprits }) {
  const runner = session.runner;
  const mechanismBase = { status: 'unavailable', mechanism: null, covers: [], scope: 'test', changes: [] };
  if (!runner.fingerprint) return { ...mechanismBase, note: `Leak fingerprints are not available for ${runner.label}.` };
  try {
    if (runner.prepareFingerprint) await runner.prepareFingerprint(session.ctx);
    // Vitest: only the culprits run, so everything seen belongs to them.
    const ids = runner.fingerprint === 'external' ? [...culprits] : arrange(session, culprits, target);
    const result = await session.execute({ ids, seed: null, fingerprint: true }, `leak fingerprint of ${culprits.length > 1 ? `${culprits.length} tests` : shortName(culprits[0])}`);
    const mechanism = runner.fingerprint === 'external' ? 'external-fs' : runner.name === 'jest' ? (session.ctx.fpSetup ? 'jest-setup' : 'jest-reporter') : 'pytest-plugin';
    const covers = COVERS[mechanism];
    const raw = [];
    let scope = 'test';
    if (runner.fingerprint === 'external') {
      scope = 'run';
      for (const c of result.fingerprint || []) raw.push(c);
    } else {
      const seen = new Set();
      for (const rec of result.fingerprint || []) {
        const id = recordId(session, rec, culprits);
        if (!id) continue;
        if (rec.scope === 'file') scope = 'file';
        seen.add(id);
        for (const c of rec.changes || []) raw.push({ ...c, test: id });
      }
      if (!seen.size) return { ...mechanismBase, mechanism, covers, run: result.index, note: 'The extra run did not report on the suspected test(s), so what they change is unknown.' };
    }
    const all = sanitizeChanges(raw);
    const changes = dedupe(all).slice(0, MAX_CHANGES);
    const note = notes(mechanism, scope, all.length - changes.length);
    return { status: changes.length ? 'measured' : 'empty', mechanism, covers, scope, run: result.index, changes, ...(note ? { note } : {}) };
  } catch (err) {
    return { ...mechanismBase, note: `The fingerprint run failed: ${String(err.message).split('\n')[0]}` };
  }
}

function notes(mechanism, scope, extra) {
  const n = [];
  if (mechanism === 'jest-reporter') n.push('Measured from outside Jest: files and working directory only (module state and environment are not visible, because the project already uses a setup config whoflaked could not extend).');
  if (mechanism === 'external-fs') n.push('Measured from outside the test process (the project tree before and after the run of the suspected test(s)): files only. Vitest runs tests in worker processes, so module state and environment are not visible.');
  if (scope === 'file') n.push('Changes are per test file, not per test.');
  if (extra > 0) n.push(`${extra} more change(s) not shown.`);
  return n.join(' ') || undefined;
}

function dedupe(changes) {
  const seen = new Set();
  return changes.filter((c) => {
    const k = JSON.stringify([c.kind, c.name, c.change, c.before, c.after, c.test]);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function shortName(id) {
  return id.split(/ > |::/).pop();
}

/**
 * After a confirmed culprit: fingerprint it (one extra run) and attach the
 * result as `investigation.leak`. Does nothing for unconfirmed, budget-limited
 * or culprit-less investigations, or when `enabled` is false.
 */
export async function attachLeak(session, investigation, { enabled = true } = {}) {
  if (!enabled || !investigation || !session.runner || !session.runner.fingerprint) return investigation;
  if (!investigation.confirmed || !['found', 'combination'].includes(investigation.status) || !investigation.culprits.length) return investigation;
  const leak = await measureLeak(session, { target: investigation.target, culprits: investigation.culprits });
  investigation.leak = { ...leak };
  if (leak.status === 'measured') {
    const suggestion = suggestFix({ runner: session.runner.name, mode: investigation.mode, target: investigation.target, culprit: investigation.culprits[0], changes: leak.changes });
    if (suggestion) investigation.leak.suggestion = suggestion;
  }
  return investigation;
}

/** Whole-tree snapshot for runners that cannot report from inside (Vitest). */
export function snapshotTree(root) {
  return js.snapshotFs(root);
}
export function diffTree(a, b) {
  return js.diffFs(a, b);
}

