import { spawn } from 'node:child_process';

const IS_WIN = process.platform === 'win32';

const active = new Set();

/** Kill every child started by run() that is still alive, with its whole tree. */
export function killAllActive() {
  for (const child of active) killTree(child);
}

/** Kill a process and everything it started. Never throws. */
export function killTree(child) {
  if (!child || child.pid == null) return;
  try {
    if (IS_WIN) {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
    } else {
      process.kill(-child.pid, 'SIGKILL');
    }
  } catch {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
  }
}

/**
 * Run a command without a shell (no quoting problems on any OS).
 * Resolves with { code, signal, stdout, stderr, timedOut, ms }; never rejects
 * for a non-zero exit, only when the program cannot be started.
 *
 * On POSIX the child leads its own process group so a timeout can kill the
 * whole tree. The result is also settled shortly after the child exits, even
 * if a lingering grandchild still holds the output pipes open.
 */
export function run(cmd, args, { cwd, env, timeoutMs = 0, maxBuffer = 4 * 1024 * 1024, exitGraceMs = 300 } = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let child;
    try {
      child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: !IS_WIN });
    } catch (err) {
      reject(err);
      return;
    }
    active.add(child);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let timer;
    let graceTimer;
    const keepTail = (buf, chunk) => {
      const next = buf + chunk;
      return next.length > maxBuffer ? next.slice(next.length - maxBuffer) : next;
    };
    child.stdout.on('data', (d) => { stdout = keepTail(stdout, d.toString()); });
    child.stderr.on('data', (d) => { stderr = keepTail(stderr, d.toString()); });
    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      active.delete(child);
      clearTimeout(timer);
      clearTimeout(graceTimer);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code, signal, stdout, stderr, timedOut, ms: Date.now() - started });
    };
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
        // The pipes close once the tree is dead; do not wait forever if not.
        graceTimer = setTimeout(() => finish(child.exitCode, child.signalCode ?? 'SIGKILL'), 1000);
      }, timeoutMs);
    }
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      active.delete(child);
      clearTimeout(timer);
      clearTimeout(graceTimer);
      reject(err);
    });
    child.on('exit', (code, signal) => {
      // Give buffered output a moment to arrive, then stop waiting for pipes.
      clearTimeout(graceTimer);
      graceTimer = setTimeout(() => finish(code, signal), exitGraceMs);
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}
