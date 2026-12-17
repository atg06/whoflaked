import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'whoflaked.js');
const skip = process.platform === 'win32' ? 'POSIX process groups' : false;

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function until(fn, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`[OZ-007] ${signal} kills the whole test process tree, cleans the temp folder and exits 130`, { skip }, async () => {
    const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-sig-proj-'));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-sig-tmp-'));
    const pidFile = path.join(proj, 'grandchild.pid');
    // A fake "jest" whose run starts a long-lived grandchild.
    const jest = path.join(proj, 'node_modules', 'jest');
    fs.mkdirSync(path.join(jest, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ devDependencies: { jest: '^30' } }));
    fs.writeFileSync(path.join(jest, 'package.json'), JSON.stringify({ name: 'jest', version: '30.0.0', bin: { jest: 'bin/jest.js' } }));
    fs.writeFileSync(path.join(jest, 'bin', 'jest.js'), `
      const { spawn } = require('node:child_process');
      const g = spawn('sleep', ['300'], { stdio: 'ignore' });
      require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(g.pid));
      setInterval(() => {}, 1000);
    `);
    const child = spawn(process.execPath, [BIN, '-q', '--no-save'], { cwd: proj, env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp }, stdio: 'ignore' });
    const exited = new Promise((resolve) => child.on('exit', (code, sig) => resolve({ code, sig })));
    let grandchild;
    try {
      grandchild = Number(await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8'), 15000, 'the grandchild to start'));
      assert.ok(alive(grandchild));
      child.kill(signal);
      const r = await exited;
      assert.equal(r.code, 130, JSON.stringify(r));
      await until(() => !alive(grandchild), 5000, 'the grandchild to die');
      assert.deepEqual(fs.readdirSync(tmp).filter((n) => n.startsWith('whoflaked-')), []);
    } finally {
      if (grandchild && alive(grandchild)) process.kill(grandchild, 'SIGKILL');
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  });
}
