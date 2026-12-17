import { palette } from '../util/color.js';

const code = (s) => '`' + String(s).replace(/`/g, 'ˋ') + '`';
const MAX = 20;

function list(items, fmt) {
  const shown = items.slice(0, MAX).map(fmt).join(', ');
  return items.length > MAX ? `${shown} and ${items.length - MAX} more` : shown;
}

export function renderBaseline(cmp, { stream = process.stdout } = {}) {
  if (!cmp) return '';
  const c = palette(stream);
  const out = [''];
  out.push(`${c.bold('New since baseline:')} ${cmp.new.length ? c.red(list(cmp.new, (t) => t.id)) : c.green('none')}`);
  out.push(`${c.bold('Fixed:')} ${cmp.fixed.length ? c.green(list(cmp.fixed, (t) => t.id)) : c.dim('none')}`);
  out.push('');
  return out.join('\n');
}

export function markdownBaseline(cmp) {
  if (!cmp) return '';
  const lines = ['### Compared with baseline', ''];
  lines.push(`- **New since baseline:** ${cmp.new.length ? list(cmp.new, (t) => code(t.id)) : 'none'}`);
  lines.push(`- **Fixed:** ${cmp.fixed.length ? list(cmp.fixed, (t) => code(t.id)) : 'none'}`);
  lines.push('');
  return lines.join('\n');
}
