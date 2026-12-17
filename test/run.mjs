// Cross-platform test entry: Node < 21 does not expand globs for --test and
// Windows shells do not either, so list the files here.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2] || 'test/unit';
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.test.js')).sort().map((f) => path.join(dir, f));
if (dir.includes('integration')) {
  // Integration tests drive real test runners in shared fixture folders: one file at a time.
  let failed = 0;
  for (const f of files) {
    const r = spawnSync(process.execPath, ['--test', f], { stdio: 'inherit' });
    if (r.status !== 0) failed++;
  }
  process.exit(failed ? 1 : 0);
}
const r = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(r.status ?? 1);
