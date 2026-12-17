// whoflaked reporter for Jest (>= 27). Appends one JSON line per finished
// test, file by file, to the file named by WHOFLAKED_OUT. whoflaked always
// runs Jest with --runInBand, so file order is execution order.
'use strict';
const fs = require('node:fs');

function flatten(msg) {
  if (!msg) return undefined;
  // Jest failure messages carry ANSI colours and stack traces.
  const clean = String(msg).replace(/\u001b\[[0-9;]*m/g, '').trim().split('\n');
  const first = (clean.find((l) => l.trim() && !l.trim().startsWith('●')) || clean[0]).trim();
  const pick = (label) => {
    const line = clean.find((l) => l.trim().startsWith(label));
    return line ? line.trim().slice(label.length).trim() : null;
  };
  const expected = pick('Expected:') || pick('Expected length:');
  const received = pick('Received:') || pick('Received length:');
  const detail = expected !== null && received !== null ? ` (expected ${expected}, received ${received})` : '';
  return (first.replace(/^Error:\s*/, '') + detail).slice(0, 300);
}

class WhoflakedJestReporter {
  constructor(globalConfig) {
    this.out = process.env.WHOFLAKED_OUT;
    this.seq = 0;
    // Fingerprint fallback: when the in-sandbox setup file could not be added,
    // measure files and cwd around each test file from out here (whoflaked
    // runs Jest in band, so the file system is shared).
    this.fp = process.env.WHOFLAKED_FP_MODE === 'reporter' && process.env.WHOFLAKED_FP ? require('./fingerprint-js.cjs') : null;
    this.fpRoot = process.env.WHOFLAKED_FP_ROOT || (globalConfig && globalConfig.rootDir) || process.cwd();
    this.fpBefore = new Map();
  }
  onTestStart(test) {
    if (this.fp) this.fpBefore.set(test.path, { fs: this.fp.snapshotFs(this.fpRoot), cwd: this.fp.cwd() });
  }
  write(rec) {
    if (!this.out) return;
    fs.appendFileSync(this.out, JSON.stringify(rec) + '\n');
  }
  onTestResult(test, result) {
    if (result.testExecError) {
      this.write({ kind: 'file-error', file: test.path, error: flatten(result.testExecError.message) });
    }
    let fpChanges = null;
    const fpBefore = this.fp && this.fpBefore.get(test.path);
    if (fpBefore) {
      fpChanges = [...this.fp.diffCwd(fpBefore.cwd, this.fp.cwd()), ...this.fp.diffFs(fpBefore.fs, this.fp.snapshotFs(this.fpRoot))];
      this.fpBefore.delete(test.path);
    }
    for (const t of result.testResults) {
      if (fpChanges && t.status !== 'pending' && t.status !== 'skipped') {
        try { fs.appendFileSync(process.env.WHOFLAKED_FP, JSON.stringify({ kind: 'fingerprint', file: test.path, names: [...t.ancestorTitles, t.title], scope: 'file', changes: fpChanges }) + '\n'); } catch { /* best effort */ }
      }
      let status = t.status === 'passed' ? 'passed' : t.status === 'failed' ? 'failed' : 'skipped';
      // jest.retryTimes() hides flakiness: a pass that needed retries is a failure here.
      const retried = status === 'passed' && t.invocations > 1;
      if (retried) status = 'failed';
      this.write({
        kind: 'test',
        seq: this.seq++,
        file: test.path,
        names: [...t.ancestorTitles, t.title],
        status,
        duration: t.duration ?? null,
        error: retried ? `passed only after ${t.invocations - 1} retries` : status === 'failed' ? flatten(t.failureMessages && t.failureMessages[0]) : undefined,
      });
    }
  }
  onRunComplete() {
    this.write({ kind: 'end' });
  }
}
module.exports = WhoflakedJestReporter;
