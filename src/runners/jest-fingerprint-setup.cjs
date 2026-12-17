// whoflaked: added to Jest's setupFilesAfterEnv (next to the project's own
// entries) only for the one fingerprint run. Records, per test, what changed
// in the sandbox: the project's CommonJS module exports (via require.cache),
// process.env, the working directory and the files under the project.
'use strict';
const fp = require('./fingerprint-js.cjs');

const out = process.env.WHOFLAKED_FP;
const root = process.env.WHOFLAKED_FP_ROOT || process.cwd();

if (out && typeof beforeEach === 'function' && typeof afterAll === 'function') {
  const fs = require('node:fs');
  const take = () => ({
    fs: fp.snapshotFs(root),
    env: fp.snapshotEnv(),
    cwd: fp.cwd(),
    mods: fp.snapshotModules(require.cache, root),
  });
  let prev = null;
  // A test's window runs from its own start to the start of the next test (or
  // the end of the file), so the user's afterEach clean-up counts as part of it.
  const flush = () => {
    if (!prev) return null;
    const now = take();
    const changes = [
      ...fp.diffModules(prev.state.mods, now.mods),
      ...fp.diffEnv(prev.state.env, now.env),
      ...fp.diffCwd(prev.state.cwd, now.cwd),
      ...fp.diffFs(prev.state.fs, now.fs),
    ];
    try { fs.appendFileSync(out, JSON.stringify({ kind: 'fingerprint', file: prev.file, name: prev.name, changes }) + '\n'); } catch { /* best effort */ }
    return now;
  };
  beforeEach(() => {
    const now = flush() || take();
    const st = expect.getState();
    prev = { file: st.testPath, name: st.currentTestName, state: now };
  });
  afterAll(() => {
    flush();
    prev = null;
  });
}
