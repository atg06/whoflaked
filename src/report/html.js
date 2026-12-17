import { ORDER, TITLES, rate, culpritLine, fixHint, leakView, runsSummary } from './shared.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

/** A single self-contained HTML file: no scripts, no external requests. */
export function htmlDetect(report) {
  const { full, targeted, seconds, breakdown } = runsSummary(report);
  const tt = report.totals;
  const fullRuns = report.runs.filter((r) => r.requested === null);
  const interesting = report.tests.filter((t) => ORDER.includes(t.category));

  const tiles = [
    ['stable', tt.stable, 'ok'],
    ['order-dependent', tt.victim + tt.brittle, 'bad'],
    ['non-deterministic', tt.nondeterministic, 'warn'],
    ['always failing', tt.broken, 'mute'],
  ].map(([label, n, cls]) => `<div class="tile ${n ? cls : ''}"><b>${n}</b><span>${label}</span></div>`).join('');

  const sym = (r) => (r.seed == null ? '▶' : r.kind === 'confirm shuffle' ? '↻' : '⤨');
  const head = fullRuns.map((r) => `<th title="${esc(r.kind)}${r.seed != null ? ` · seed ${r.seed}` : ''}">${sym(r)}</th>`).join('');
  const matrix = interesting.length
    ? `<table class="matrix"><thead><tr><th class="name">test</th>${head}</tr></thead><tbody>${interesting.map((t) => {
        const cells = fullRuns.map((r) => {
          const o = t.outcomes.find((x) => x.run === r.index);
          const s = o ? o.status : 'missing';
          return `<td class="${s}" title="${esc(s)}"></td>`;
        }).join('');
        return `<tr><td class="name">${esc(t.id)}</td>${cells}</tr>`;
      }).join('')}</tbody></table><p class="legend"><i class="passed"></i>passed <i class="failed"></i>failed <i class="missing"></i>did not run · ▶ normal order · ⤨ shuffled · ↻ same shuffle again</p>`
    : '';

  const sections = ORDER.map((cat) => {
    const items = report.tests.filter((t) => t.category === cat);
    if (!items.length) return '';
    return `<h2>${esc(TITLES[cat])} <small>${items.length}</small></h2>${items.map((t) => {
      const cl = culpritLine(t);
      const culprit = cl && cl.label
        ? `<div class="culprit"><span>${esc(cl.label)}</span>${cl.ids.map((id) => `<code>${esc(id)}</code>`).join('')}${cl.confirmed ? '<em>confirmed</em>' : ''}</div>`
        : '';
      const hint = fixHint(t);
      const lv = leakView(t);
      const leakHtml = lv && lv.lines.length ? `<ul class="leak">${lv.lines.map((l) => `<li><code>${esc(l)}</code></li>`).join('')}</ul>${lv.note ? `<p class="note">${esc(lv.note)}</p>` : ''}` : '';
      const fixHtml = lv && lv.suggestion
        ? `<div class="fix"><b>Fix:</b> ${esc(lv.suggestion.title)}<pre>${esc(lv.suggestion.code.trimEnd())}</pre></div>`
        : hint ? `<p class="fix"><b>Fix:</b> ${esc(hint)}</p>` : '';
      return `<article class="${cat}"><h3><code>${esc(t.id)}</code></h3>${culprit}${cl && cl.note ? `<p class="note">${esc(cl.note)}</p>` : ''}${leakHtml}${t.evidence ? `<p class="ev">${esc(t.evidence)}</p>` : ''}${t.error ? `<pre>${esc(t.error)}</pre>` : ''}${cat !== 'broken' ? `<p class="rate">${esc(rate(t))}</p>` : ''}${fixHtml}</article>`;
    }).join('')}`;
  }).join('');

  const errors = report.fileErrors.length
    ? `<h2>Could not run</h2><ul>${report.fileErrors.map((e) => `<li><code>${esc(e.file || '?')}</code> ${esc(e.error)}</li>`).join('')}</ul>`
    : '';

  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>whoflaked report</title>
<style>
:root{--bg:#fbfaf7;--fg:#1d1b16;--mute:#6b665c;--card:#fff;--line:#e6e2d8;--ok:#2f7d4a;--bad:#c2410c;--warn:#b7791f;--gray:#8a8578;--code:#f3f0e8}
@media (prefers-color-scheme:dark){:root{--bg:#15140f;--fg:#ece8dd;--mute:#a19b8c;--card:#1d1c16;--line:#2e2c24;--ok:#5fbf7f;--bad:#f0844c;--warn:#e3b04b;--gray:#77715f;--code:#26241d}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:980px;margin:0 auto;padding:40px 24px 80px}
header h1{font-size:28px;margin:0 0 4px;letter-spacing:-.02em}header p{margin:0;color:var(--mute)}
.tiles{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:28px 0}
.tile{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px}.tile b{display:block;font-size:28px;font-variant-numeric:tabular-nums}.tile span{color:var(--mute);font-size:13px}
.tile.ok b{color:var(--ok)}.tile.bad b{color:var(--bad)}.tile.warn b{color:var(--warn)}.tile.mute b{color:var(--gray)}
h2{font-size:18px;margin:36px 0 12px}h2 small{color:var(--mute);font-weight:400}
article{background:var(--card);border:1px solid var(--line);border-left:4px solid var(--gray);border-radius:10px;padding:14px 18px;margin:10px 0}
article.victim,article.brittle{border-left-color:var(--bad)}article.nondeterministic{border-left-color:var(--warn)}
article h3{margin:0 0 6px;font-size:14px;font-weight:600;word-break:break-word}
code{font:13px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:var(--code);padding:1px 6px;border-radius:5px}
article h3 code{background:none;padding:0}
.culprit{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:6px 0}.culprit span{color:var(--mute);font-size:13px}.culprit em{font-style:normal;color:var(--ok);font-size:12px;font-weight:600}
pre{background:var(--code);padding:8px 10px;border-radius:6px;overflow:auto;font-size:12.5px;margin:8px 0}
.leak{list-style:none;margin:6px 0;padding:0}.leak li{margin:2px 0}.fix pre{margin:6px 0 0}
.note,.ev,.rate{color:var(--mute);font-size:13px;margin:4px 0}.fix{font-size:13px;margin:8px 0 0}
.matrix{border-collapse:separate;border-spacing:3px;font-size:12px;width:100%;margin-top:8px}.matrix th{color:var(--mute);font-weight:400}
.matrix td.name,.matrix th.name{text-align:left;max-width:520px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,Menlo,Consolas,monospace}
.matrix td:not(.name){width:22px;height:18px;border-radius:4px}
td.passed,i.passed{background:var(--ok)}td.failed,i.failed{background:var(--bad)}td.missing,td.skipped,i.missing{background:var(--line)}
.legend{color:var(--mute);font-size:12px}.legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin:0 4px 0 10px;vertical-align:-1px}
footer{margin-top:48px;color:var(--mute);font-size:12.5px;border-top:1px solid var(--line);padding-top:14px}
@media (max-width:640px){.tiles{grid-template-columns:repeat(2,1fr)}}
</style></head><body><main>
<header><h1>whoflaked report</h1><p>${esc(report.runner.label)} ${esc(report.runner.version)} · ${tt.tests} tests · ${full} full runs (${breakdown})${targeted ? ` + ${targeted} targeted` : ''} · ${seconds.toFixed(1)} s</p></header>
<div class="tiles">${tiles}</div>
${interesting.length ? `<h2>Every run, test by test</h2>${matrix}` : '<h2>No flaky tests found</h2>'}
${sections}${errors}
<footer>Reproduce these runs with <code>whoflaked --seed ${report.seed}</code>. Fail rates count only the runs in which the test ran; the range is a 95% Wilson interval, wide on purpose when there are few runs. Generated ${esc(new Date().toISOString())}.</footer>
</main></body></html>
`;
}
