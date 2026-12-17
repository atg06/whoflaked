// whoflaked reporter for Mocha (>= 10). Appends one JSON line per finished
// test, in execution order, to the file named by WHOFLAKED_OUT. whoflaked runs
// Mocha in one process (never --parallel), so event order is execution order.
'use strict';
const fs = require('node:fs');

function short(v) {
  let s;
  try {
    s = typeof v === 'string' ? JSON.stringify(v) : typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v);
  } catch {
    s = String(v);
  }
  return s.length > 80 ? s.slice(0, 77) + '...' : s;
}

function flatten(err) {
  if (!err) return undefined;
  const msg = String(err.message ?? err).replace(/\u001b\[[0-9;]*m/g, '').trim();
  const first = (msg.split('\n').find((l) => l.trim()) || err.name || 'failed').trim();
  const hasDiff = err.expected !== undefined && err.actual !== undefined;
  const detail = hasDiff ? ` (expected ${short(err.expected)}, received ${short(err.actual)})` : '';
  // assert's own message already says "expected ... !== ..." for strictEqual.
  return (first.replace(/:\s*$/, '') + detail).slice(0, 300);
}

function WhoflakedMochaReporter(runner) {
  const out = process.env.WHOFLAKED_OUT;
  let seq = 0;
  const write = (rec) => {
    if (out) fs.appendFileSync(out, JSON.stringify(rec) + '\n');
  };
  const record = (test, status, error) => {
    write({
      kind: 'test',
      seq: seq++,
      file: test.file || (test.parent && test.parent.file) || '',
      names: typeof test.titlePath === 'function' ? test.titlePath() : [test.fullTitle()],
      status,
      duration: typeof test.duration === 'number' ? test.duration : null,
      error,
    });
  };

  runner.on('pass', (test) => {
    // this.retries(n) hides flakiness: a pass that needed retries is a failure here.
    const retried = typeof test.currentRetry === 'function' ? test.currentRetry() : 0;
    if (retried > 0) record(test, 'failed', `passed only after ${retried} ${retried === 1 ? 'retry' : 'retries'}`);
    else record(test, 'passed');
  });
  runner.on('pending', (test) => record(test, 'skipped'));
  runner.on('fail', (test, err) => {
    if (test.type === 'hook') {
      // A failing hook ends its suite. Blame the test it was running for (a
      // beforeEach/afterEach), and say what happened to the rest of the suite.
      const current = test.ctx && test.ctx.currentTest;
      const where = `${test.title}${test.parent && test.parent.fullTitle() ? ` of "${test.parent.fullTitle()}"` : ''}`;
      const error = `${where} failed: ${flatten(err)}`.slice(0, 300);
      if (current) record(current, 'failed', error);
      else write({ kind: 'file-error', file: test.file || (test.parent && test.parent.file) || '', error });
      return;
    }
    record(test, 'failed', flatten(err));
  });
  runner.once('end', () => write({ kind: 'end' }));
}
module.exports = WhoflakedMochaReporter;
