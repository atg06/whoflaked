import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const HISTORY_FILE = 'history.jsonl';
export const MAX_RECORDS = 200;
const FLAKY = new Set(['victim', 'brittle', 'nondeterministic']);

/** HEAD commit of the repo in `cwd`, or null (no git, not a repo, no commits). Never throws. */
export function gitCommit(cwd) {
  try {
    const r = spawnSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    if (r.error || r.status !== 0) return null;
    const sha = r.stdout.trim();
    return /^[0-9a-f]{7,64}$/i.test(sha) ? sha : null;
  } catch { return null; }
}

/** One history line for a detect report. */
export function buildEntry(report, { commit = null, version = null, at = new Date().toISOString() } = {}) {
  return {
    at,
    seed: report.seed ?? null,
    runner: { name: report.runner?.name ?? null, version: report.runner?.version ?? null },
    whoflaked: version,
    commit,
    totals: { ...report.totals },
    flaky: report.tests
      .filter((t) => FLAKY.has(t.category))
      .map((t) => ({ id: t.id, category: t.category, fails: t.fails, runs: t.runs })),
  };
}

/** Parse history.jsonl text; unreadable lines are skipped. */
export function parseHistory(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line);
      if (o && typeof o === 'object' && Array.isArray(o.flaky)) out.push(o);
    } catch { /* skip a damaged line */ }
  }
  return out;
}

export function readHistory(dir) {
  try { return parseHistory(fs.readFileSync(path.join(dir, HISTORY_FILE), 'utf8')); } catch { return []; }
}

/** Records are trimmed to `max` only once the file holds more than this many lines (a trim is the only rewrite). */
export const TRIM_THRESHOLD = 400;

/**
 * Append one record with a single appendFileSync (one write call, O_APPEND:
 * concurrent processes do not overwrite each other). Only when the file has
 * grown past `threshold` lines is it rewritten to its last `max` records, via
 * a temporary file and an atomic rename; a failed rewrite removes the temporary
 * file and leaves the history as it was. Returns the number of records kept
 * (after a trim) or the number of lines seen.
 */
export function appendHistory(dir, entry, max = MAX_RECORDS, threshold = TRIM_THRESHOLD) {
  const file = path.join(dir, HISTORY_FILE);
  fs.appendFileSync(file, JSON.stringify(entry) + '\n');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return 1; }
  const lines = text.split('\n').filter((l) => l.trim());
  if (lines.length <= Math.max(threshold, max)) return lines.length;
  const kept = parseHistory(lines.join('\n')).slice(-max);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, kept.map((e) => JSON.stringify(e)).join('\n') + '\n');
    fs.renameSync(tmp, file);
  } catch {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    return lines.length;
  }
  return kept.length;
}

/** Per flaky test: how often seen, last category, first and last time. Most frequent first. */
export function trends(records) {
  const map = new Map();
  for (const rec of records) {
    for (const f of rec.flaky) {
      let t = map.get(f.id);
      if (!t) { t = { id: f.id, seen: 0, category: f.category, first: rec.at, last: rec.at }; map.set(f.id, t); }
      t.seen++;
      t.category = f.category;
      t.last = rec.at;
    }
  }
  const total = records.length;
  return [...map.values()]
    .map((t) => ({ ...t, of: total }))
    .sort((a, b) => b.seen - a.seen || (a.last < b.last ? 1 : -1) || a.id.localeCompare(b.id));
}

// ---- baseline comparison -------------------------------------------------

export function isFlaky(category) { return FLAKY.has(category); }

/** Load and validate a previous report.json. Throws a USAGE error when unusable. */
export function loadBaseline(file) {
  const bad = (m) => Object.assign(new Error(m), { code: 'USAGE' });
  let data;
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (err) {
    throw bad(`Cannot read --baseline ${file}: ${err.code === 'ENOENT' ? 'no such file' : 'not valid JSON'}.`);
  }
  if (!data || !Array.isArray(data.tests)) throw bad(`--baseline ${file} is not a whoflaked report.json.`);
  return data;
}

/**
 * Compare a report with an earlier one. Marks each test `isNew` and returns
 * { new, fixed }. new: flaky now, not flaky (stable, broken, skipped or absent) before.
 * fixed: flaky before, stable now (a test that vanished is not called fixed).
 */
export function compareBaseline(report, baseline, file = null) {
  const before = new Map(baseline.tests.map((t) => [t.id, t.category]));
  const fresh = [];
  const fixed = [];
  for (const t of report.tests) {
    const was = before.get(t.id);
    t.isNew = isFlaky(t.category) && !(was && isFlaky(was));
    if (t.isNew) fresh.push({ id: t.id, category: t.category, was: was ?? null });
    if (t.category === 'stable' && was && isFlaky(was)) fixed.push({ id: t.id, was });
  }
  return { file, generatedAt: baseline.generatedAt ?? null, new: fresh, fixed };
}
