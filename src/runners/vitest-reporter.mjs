// whoflaked reporter for Vitest (>= 3). Appends one JSON line per finished
// test, in the order Vitest reports them, to the file named by WHOFLAKED_OUT.
import fs from 'node:fs';

function flatten(err) {
  if (!err) return undefined;
  const msg = String(err.message ?? err).split('\n')[0];
  return msg.slice(0, 300);
}

export default class WhoflakedVitestReporter {
  constructor() {
    this.out = process.env.WHOFLAKED_OUT;
    this.seq = 0;
  }
  write(rec) {
    if (!this.out) return;
    fs.appendFileSync(this.out, JSON.stringify(rec) + '\n');
  }
  onTestCaseResult(testCase) {
    const r = testCase.result();
    const names = [];
    let p = testCase.parent;
    while (p && p.type === 'suite') { names.unshift(p.name); p = p.parent; }
    names.push(testCase.name);
    const status = r.state === 'passed' ? 'passed' : r.state === 'failed' ? 'failed' : 'skipped';
    const d = testCase.diagnostic?.();
    this.write({
      kind: 'test',
      seq: this.seq++,
      file: testCase.module.moduleId,
      names,
      status,
      duration: d?.duration ?? null,
      error: status === 'failed' ? flatten(r.errors?.[0]) : undefined,
    });
  }
  onTestModuleEnd(testModule) {
    const errs = testModule.errors?.() ?? [];
    if (errs.length) {
      this.write({ kind: 'file-error', file: testModule.moduleId, error: flatten(errs[0]) });
    }
  }
  onTestRunEnd(_modules, unhandled) {
    if (unhandled && unhandled.length) {
      this.write({ kind: 'run-error', error: flatten(unhandled[0]) });
    }
    this.write({ kind: 'end' });
  }
}
