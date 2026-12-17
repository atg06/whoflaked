// Renders docs/demo.svg from a real run of whoflaked on the pytest fixture
// (shows the "changed:" leak lines). Usage: node scripts/render-demo.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = path.join(root, 'test', 'fixtures', 'pytest-app');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-demo-'));
for (const e of fs.readdirSync(fixture)) {
  if (['.flip', '.whoflaked'].includes(e)) continue;
  if (e === 'node_modules') fs.symlinkSync(path.join(fixture, e), path.join(work, e), 'junction');
  else fs.cpSync(path.join(fixture, e), path.join(work, e), { recursive: true });
}
const r = spawnSync(process.execPath, [path.join(root, 'bin', 'whoflaked.js'), '--runner', 'pytest', '--seed', '42', '--no-save', '-q'], { cwd: work, encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '1' } });
const text = r.stdout.replace(/\n+$/, '');

const COLORS = { 31: '#ff6b5e', 32: '#5fd38d', 33: '#f2c55c', 35: '#d68cf2', 36: '#5cc8f2', 90: '#7d8590' };
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const lines = text.split('\n').map((line) => {
  let fg = null; let bold = false; let dim = false; let out = '';
  for (const part of line.split(/(\u001b\[[0-9;]*m)/)) {
    const m = part.match(/^\u001b\[([0-9;]*)m$/);
    if (m) {
      for (const code of m[1].split(';').map(Number)) {
        if (code === 1) bold = true; else if (code === 2) dim = true; else if (code === 22) { bold = false; dim = false; }
        else if (code === 39) fg = null; else if (COLORS[code]) fg = COLORS[code];
      }
      continue;
    }
    if (!part) continue;
    const attrs = [`fill="${fg || (dim ? '#7d8590' : '#e6edf3')}"`];
    if (bold) attrs.push('font-weight="700"');
    out += `<tspan ${attrs.join(' ')}>${esc(part)}</tspan>`;
  }
  return out;
});

const lh = 19; const top = 52; const width = 980;
const height = top + lines.length * lh + 24;
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="whoflaked terminal output">
<rect width="${width}" height="${height}" rx="12" fill="#0d1117"/>
<circle cx="24" cy="22" r="6" fill="#ff5f57"/><circle cx="44" cy="22" r="6" fill="#febc2e"/><circle cx="64" cy="22" r="6" fill="#28c840"/>
<text x="${width / 2}" y="27" text-anchor="middle" fill="#7d8590" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="13">$ npx whoflaked</text>
<g font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="13.5" xml:space="preserve">
${lines.map((l, i) => `<text x="22" y="${top + i * lh}">${l}</text>`).join('\n')}
</g></svg>
`;
fs.writeFileSync(path.join(root, 'docs', 'demo.svg'), svg);
fs.rmSync(work, { recursive: true, force: true });
console.log(`docs/demo.svg: ${lines.length} lines`);
