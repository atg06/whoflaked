// Shared by the Jest setup file (inside Jest's sandbox), the Jest reporter and
// whoflaked itself: take cheap snapshots of what a test can leave behind and
// diff two of them. Plain CommonJS, no dependencies, never throws.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const util = require('node:util');
const crypto = require('node:crypto');

// ---- redaction (one implementation; src/core/redact.js re-exports it) -------
const HIDDEN = '<hidden>';

// Whole-part names (split on _ . - [ ] quotes and camelCase boundaries).
const EXACT_PARTS = new Set(['pw', 'pwd', 'pass', 'dsn', 'jwt', 'key', 'keys', 'auth', 'oauth', 'authorization', 'salt', 'cert', 'certs', 'sig']);
// Substrings inside a part.
const SUBSTR = /(secret|token|passw|passwd|credential|private|cookie|session|signature|apikey|[a-z0-9]key$|authn|authz|bearer)/i;

function nameParts(name) {
  return String(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((p) => p.toLowerCase());
}

/** True when the name alone says the value is secret (url/uri are decided by content). */
function isSensitiveName(name) {
  for (const p of nameParts(name)) {
    if (EXACT_PARTS.has(p) || SUBSTR.test(p)) return true;
  }
  return false;
}

const KEY = String.raw`[A-Za-z0-9_.\-]*`;
const SENS_KEY_WORD = String.raw`(?:secret|token|passw[a-z]*|pwd|pw|pass|credential[a-z]*|private[_.\-]?key|api[_.\-]?key|access[_.\-]?key|[a-z0-9]*key|dsn|jwt|cookie|session[a-z_]*|salt|auth[a-z]*|cert[a-z]*|signature|sig|bearer)`;
// optional quote, key containing a sensitive word, optional quote, : or =
const PAIR = new RegExp(String.raw`(['"]?)(${KEY}${SENS_KEY_WORD}${KEY})\1(\s*[:=]\s*)`, 'gi');

function entropy(s) {
  const n = new Map();
  for (const ch of s) n.set(ch, (n.get(ch) || 0) + 1);
  let h = 0;
  for (const c of n.values()) { const p = c / s.length; h -= p * Math.log2(p); }
  return h;
}

/** End index (exclusive) of the value that starts at `i` in `s`. */
function valueEnd(s, i) {
  const c = s[i];
  if (c === undefined) return i;
  if (c === '"' || c === "'") {
    let j = i + 1;
    while (j < s.length && s[j] !== c) j += s[j] === '\\' ? 2 : 1;
    return Math.min(j + 1, s.length);
  }
  if (c === '{' || c === '[' || c === '(') {
    let depth = 0;
    let q = null;
    for (let j = i; j < s.length; j++) {
      const d = s[j];
      if (q) { if (d === '\\') j++; else if (d === q) q = null; continue; }
      if (d === '"' || d === "'") q = d;
      else if (d === '{' || d === '[' || d === '(') depth++;
      else if (d === '}' || d === ']' || d === ')') { depth--; if (depth === 0) return j + 1; }
    }
    return s.length;
  }
  let j = i;
  while (j < s.length && !/[\s,;&}\])]/.test(s[j])) j++;
  return j;
}

function hidePairs(s) {
  let out = '';
  let last = 0;
  PAIR.lastIndex = 0;
  let m;
  while ((m = PAIR.exec(s))) {
    const start = m.index + m[0].length;
    if (s.slice(start, start + HIDDEN.length) === HIDDEN) continue;
    const end = valueEnd(s, start);
    if (end === start) continue;
    out += s.slice(last, start) + HIDDEN;
    last = end;
    PAIR.lastIndex = Math.max(end, PAIR.lastIndex);
  }
  return out + s.slice(last);
}

const B64 = '[A-Za-z0-9_-]';
const JWT_EYJ = new RegExp(String.raw`\beyJ${B64}{6,}\.${B64}{3,}(?:\.${B64}*)?`, 'g');
const JWT_GENERIC = new RegExp(String.raw`(?<![A-Za-z0-9_.-])${B64}{4,}\.${B64}{4,}\.${B64}{4,}(?![A-Za-z0-9_-])`, 'g');
const LONG = /(?<![A-Za-z0-9_+=-])[A-Za-z0-9_+=-]{24,}(?![A-Za-z0-9_+=-])/g;
const USERINFO = /([A-Za-z][A-Za-z0-9+.\-]*:\/\/)[^/\s@'"<>]+@/g;
const AUTH_HEADER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;

/**
 * Remove secrets from free text (a repr, a message). `entropy: false` skips
 * the long-string heuristic (for paths).
 */
function redactText(text, { entropy: scanEntropy = true } = {}) {
  let s = String(text ?? '');
  s = s.replace(USERINFO, '$1***@');
  s = s.replace(AUTH_HEADER, (m, kind) => `${kind} ${HIDDEN}`);
  s = hidePairs(s);
  s = s.replace(JWT_EYJ, HIDDEN);
  s = s.replace(JWT_GENERIC, (m) => (m.length >= 20 && (/\d/.test(m) || (/[a-z]/.test(m) && /[A-Z]/.test(m))) ? HIDDEN : m));
  if (scanEntropy) {
    s = s.replace(LONG, (m) => {
      if (m.includes(HIDDEN)) return m;
      if (/^[0-9]+$/.test(m) || !/[A-Za-z]/.test(m)) return m;
      const bare = m.replace(/[-_+/=]/g, '');
      if (bare.length < 20 || !/\d/.test(bare)) return m;
      return entropy(bare) >= 3.2 ? HIDDEN : m;
    });
  }
  return s;
}

/** A value shown for a variable: hidden outright for sensitive names, scanned otherwise. */
function redactValue(name, value, opts) {
  if (isSensitiveName(name)) return HIDDEN;
  const text = String(value ?? '');
  return redactText(text, opts);
}

/** Variable names may carry a dict key that is itself a secret: scan the bracket part only. */
function redactName(name) {
  const s = String(name ?? '');
  const i = s.indexOf('[');
  if (i < 0) return s;
  return s.slice(0, i) + redactText(s.slice(i));
}

const isHidden = (v) => /<hidden>|\*\*\*/.test(String(v ?? ''));

const IGNORE_DIRS = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', '.whoflaked', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.nox', '.hypothesis', '.idea', '.vscode', 'site-packages', 'coverage', '.nyc_output']);
const IGNORE_ENV = new Set(['PWD', 'OLDPWD', '_', 'SHLVL', 'PYTEST_CURRENT_TEST']);
const MAX_FILES = 30000;
const MAX_VALUE = 80;

function short(text, n = MAX_VALUE) {
  const t = String(text).replace(/\s*\n\s*/g, ' ');
  return t.length <= n ? t : t.slice(0, n - 1) + '…';
}

function snapshotFs(root) {
  const files = new Map();
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (files.size >= MAX_FILES) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!IGNORE_DIRS.has(e.name)) walk(full);
      } else if (e.isFile() || e.isSymbolicLink()) {
        try {
          const st = fs.lstatSync(full, { bigint: true });
          files.set(path.relative(root, full).split(path.sep).join('/'), `${st.mtimeNs}|${st.size}`);
        } catch { /* vanished while walking */ }
      }
    }
  };
  walk(root);
  return files;
}

function diffFs(a, b) {
  const out = [];
  for (const [name, sig] of b) {
    if (!a.has(name)) out.push({ kind: 'file', change: 'created', name });
    else if (a.get(name) !== sig) out.push({ kind: 'file', change: 'modified', name });
  }
  for (const name of a.keys()) if (!b.has(name)) out.push({ kind: 'file', change: 'deleted', name });
  return out.sort((x, y) => x.name.localeCompare(y.name));
}

function snapshotEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!IGNORE_ENV.has(k)) env[k] = v;
  return env;
}

/** Names only: values may be secrets. */
function diffEnv(a, b) {
  const out = [];
  for (const k of Object.keys(b)) {
    if (!(k in a)) out.push({ kind: 'env', name: k, change: 'set' });
    else if (a[k] !== b[k]) out.push({ kind: 'env', name: k, change: 'changed' });
  }
  for (const k of Object.keys(a)) if (!(k in b)) out.push({ kind: 'env', name: k, change: 'unset' });
  return out.sort((x, y) => x.name.localeCompare(y.name));
}

function cwd() {
  try { return process.cwd(); } catch { return null; }
}

function diffCwd(a, b) {
  return a !== b && a && b ? [{ kind: 'cwd', before: short(redactText(a, { entropy: false })), after: short(redactText(b, { entropy: false })) }] : [];
}

function summ(v, name) {
  const raw = rawText(v);
  return { t: summText(v, name), c: crypto.createHash('sha1').update(raw).digest('hex').slice(0, 12) };
}

function rawText(v) {
  try { return util.inspect(v, { depth: 1, breakLength: Infinity, maxArrayLength: 5, maxStringLength: 40, compact: true }); } catch { return '<unprintable>'; }
}

function summText(v, name) {
  let t;
  try { t = util.inspect(v, { depth: 1, breakLength: Infinity, maxArrayLength: 5, maxStringLength: 40, compact: true }); } catch { t = '<unprintable>'; }
  t = t.replace(/^(\[|\{) (.*) (\]|\})$/, '$1$2$3');
  return short(name !== undefined ? redactValue(name, t) : redactText(t), 200);
}

const isPlain = (v) => v !== null && typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/**
 * Exports of the project's own CommonJS modules (not node_modules, not test
 * files), from a `require.cache`-like object. Value summaries are short.
 */
function snapshotModules(cache, root, skip = []) {
  const snap = new Map();
  let keys;
  try { keys = Object.keys(cache); } catch { return snap; }
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  for (const file of keys) {
    if (!file.startsWith(prefix) || file.includes(`${path.sep}node_modules${path.sep}`) || skip.includes(file)) continue;
    if (/\.(test|spec)\.[cm]?[jt]sx?$|[\\/]__tests__[\\/]|fingerprint-js\.cjs$|jest-fingerprint-setup\.cjs$|\.json$/.test(file)) continue;
    let exp;
    try { exp = cache[file] && cache[file].exports; } catch { continue; }
    if (!exp || typeof exp !== 'object') continue;
    const mod = path.relative(root, file).replace(/\.[cm]?[jt]sx?$/, '').split(path.sep).join('/');
    let names;
    try { names = Object.keys(exp); } catch { continue; }
    for (const name of names) {
      if (name.startsWith('_')) continue;
      let v;
      try { v = exp[name]; } catch { continue; }
      if (typeof v === 'function' || typeof v === 'symbol') continue;
      const sm = summ(v, name);
      const entry = { text: sm.t, cmp: sm.c, keys: null };
      if (isPlain(v)) {
        const ks = Object.keys(v);
        if (ks.length <= 50) { entry.keys = new Map(); for (const k of ks) { try { entry.keys.set(k, typeof v[k] === 'function' ? null : summ(v[k], k)); } catch { /* getter threw */ } } }
      }
      snap.set(`${mod}.${name}`, entry);
    }
  }
  return snap;
}

const keyName = (base, k) => (/^[A-Za-z_$][\w$]*$/.test(k) ? `${base}.${k}` : `${base}[${JSON.stringify(k)}]`);

function diffModules(a, b) {
  const out = [];
  for (const [name, after] of b) {
    const before = a.get(name);
    if (!before || before.cmp === after.cmp) continue;
    if (before.keys && after.keys) {
      const per = [];
      for (const [k, v] of after.keys) {
        if (v === null) continue;
        const was = before.keys.get(k);
        if (!was || was.c !== v.c) per.push({ kind: 'var', name: redactName(keyName(name, k)), before: was === undefined ? '<missing>' : redactValue(keyName(name, k), was.t), after: redactValue(keyName(name, k), v.t) });
      }
      for (const [k, was] of before.keys) if (!after.keys.has(k) && was !== null) per.push({ kind: 'var', name: redactName(keyName(name, k)), before: redactValue(keyName(name, k), was.t), after: '<removed>' });
      if (per.length && per.length <= 5) { out.push(...per); continue; }
    }
    out.push({ kind: 'var', name, before: before.text, after: after.text });
  }
  return out;
}

module.exports = { HIDDEN, isSensitiveName, redactText, redactValue, redactName, isHidden, short, snapshotFs, diffFs, snapshotEnv, diffEnv, cwd, diffCwd, snapshotModules, diffModules };
