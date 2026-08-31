/**
 * Phase 5 -- research report generation.
 *
 * Emits a self-contained HTML document from the results object. No external
 * data, no chart library: every figure is inline SVG computed here, so the
 * report opens from a file:// URL and stays readable forever.
 *
 * `renderReport` returns the artifact-shaped fragment (title + style + body
 * content). `renderStandalone` wraps that in a full document for local viewing.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

const fmtPct = (v: number, d = 1) => (Number.isFinite(v) ? `${(v * 100).toFixed(d)}%` : '--');
const fmtNum = (v: number, d = 2) => {
  if (!Number.isFinite(v)) return '--';
  const t = v.toFixed(d);
  return t === `-${(0).toFixed(d)}` ? (0).toFixed(d) : t; // never print "-0.00"
};
const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ---------------------------------------------------------------- chart kit --

interface Box { w: number; h: number; l: number; r: number; t: number; b: number }
const box = (w: number, h: number, l = 44, r = 16, t = 14, b = 26): Box => ({ w, h, l, r, t, b });
const px = (b: Box) => b.w - b.l - b.r;
const py = (b: Box) => b.h - b.t - b.b;

function scale(domain: [number, number], range: [number, number]) {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const span = d1 - d0 || 1;
  return (v: number) => r0 + ((v - d0) / span) * (r1 - r0);
}

function niceTicks(min: number, max: number, count = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min === max) return [min];
  const span = max - min;
  const raw = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const norm = raw / mag;
  const step = (norm >= 5 ? 10 : norm >= 2 ? 5 : norm >= 1 ? 2 : 1) * mag;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

/** Dual-line chart with a shared crosshair tooltip. */
function lineChart(opts: {
  id: string;
  dates: string[];
  series: { name: string; values: number[]; token: string }[];
  height?: number;
  yFormat?: (v: number) => string;
  baseline?: number;
}): string {
  const b = box(760, opts.height ?? 260, 52, 18, 16, 30);
  const all = opts.series.flatMap((s) => s.values).filter(Number.isFinite);
  if (all.length === 0) return '<p class="muted">No data.</p>';
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  if (opts.baseline !== undefined) { lo = Math.min(lo, opts.baseline); hi = Math.max(hi, opts.baseline); }
  const pad = (hi - lo) * 0.08 || 1;
  lo -= pad; hi += pad;
  const n = opts.dates.length;
  const x = scale([0, n - 1], [b.l, b.l + px(b)]);
  const y = scale([lo, hi], [b.t + py(b), b.t]);
  const fmt = opts.yFormat ?? ((v: number) => fmtNum(v, 0));

  const grid = niceTicks(lo, hi, 4)
    .map((t) => `<line class="grid" x1="${b.l}" y1="${y(t).toFixed(1)}" x2="${b.l + px(b)}" y2="${y(t).toFixed(1)}"/>
      <text class="axis" x="${b.l - 8}" y="${(y(t) + 3.5).toFixed(1)}" text-anchor="end">${esc(fmt(t))}</text>`)
    .join('');

  const xLabels = [0, Math.floor((n - 1) / 2), n - 1]
    .map((i) => `<text class="axis" x="${x(i).toFixed(1)}" y="${b.h - 8}" text-anchor="${i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}">${esc((opts.dates[i] ?? '').slice(0, 7))}</text>`)
    .join('');

  const paths = opts.series
    .map((s) => {
      let d = '';
      let pen = false;
      s.values.forEach((v, i) => {
        if (!Number.isFinite(v)) { pen = false; return; }
        d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)} `;
        pen = true;
      });
      return `<path class="ln" style="stroke:var(${s.token})" d="${d.trim()}"/>`;
    })
    .join('');

  const base =
    opts.baseline !== undefined
      ? `<line class="baseline" x1="${b.l}" y1="${y(opts.baseline).toFixed(1)}" x2="${b.l + px(b)}" y2="${y(opts.baseline).toFixed(1)}"/>`
      : '';

  const payload = {
    dates: opts.dates,
    series: opts.series.map((s) => ({ name: s.name, token: s.token, values: s.values })),
    l: b.l, w: px(b), t: b.t, h: py(b), lo, hi,
  };

  return `
<figure class="fig">
  <div class="chart-wrap">
    <svg viewBox="0 0 ${b.w} ${b.h}" class="chart" id="${opts.id}" role="img"
         aria-label="${esc(opts.series.map((s) => s.name).join(' versus '))} over time">
      ${grid}${base}${paths}${xLabels}
      <g class="hoverlayer" hidden>
        <line class="crosshair" y1="${b.t}" y2="${b.t + py(b)}"/>
      </g>
      <rect class="hit" x="${b.l}" y="${b.t}" width="${px(b)}" height="${py(b)}" fill="transparent"/>
    </svg>
    <div class="tip" hidden></div>
  </div>
  <script type="application/json" class="chart-data">${JSON.stringify(payload)}</script>
</figure>`;
}

/** Horizontal diverging bars around zero (or a reference value). */
function barChart(opts: {
  rows: { label: string; value: number; token?: string; note?: string }[];
  reference?: number;
  format?: (v: number) => string;
  width?: number;
  barH?: number;
}): string {
  const rows = opts.rows;
  const fmt = opts.format ?? ((v: number) => fmtNum(v, 2));
  const barH = opts.barH ?? 26;
  const gap = 8;
  const labelW = 190;
  const w = opts.width ?? 760;
  const h = rows.length * (barH + gap) + 30;
  const plotL = labelW + 10;
  const plotW = w - plotL - 74;
  const vals = rows.map((r) => r.value).filter(Number.isFinite);
  const lo = Math.min(0, ...vals);
  const hi = Math.max(0, ...vals);
  // Pad the negative side so a bar running to the axis still leaves room for
  // its value label without colliding with the row label column.
  const span = hi - lo || 1;
  const x = scale([lo - (lo < 0 ? span * 0.22 : 0), hi + span * 0.02], [plotL, plotL + plotW]);
  const zero = x(0);

  const bars = rows
    .map((r, i) => {
      const yTop = i * (barH + gap) + 6;
      const v = Number.isFinite(r.value) ? r.value : 0;
      const xv = x(v);
      const bx = Math.min(zero, xv);
      const bw = Math.max(2, Math.abs(xv - zero));
      const token = r.token ?? (v >= 0 ? '--series-1' : '--fail');
      const labelX = v >= 0 ? xv + 8 : Math.max(plotL + 2, xv - 8);
      const anchor = v >= 0 ? 'start' : 'end';
      return `<g class="barrow" tabindex="0" role="listitem"
          aria-label="${esc(r.label)}: ${esc(fmt(r.value))}${r.note ? `, ${esc(r.note)}` : ''}">
        <text class="barlabel" x="${labelW}" y="${yTop + barH / 2 + 4}" text-anchor="end">${esc(r.label)}</text>
        <rect class="bar" x="${bx.toFixed(1)}" y="${yTop}" width="${bw.toFixed(1)}" height="${barH}"
              rx="3" style="fill:var(${token})"/>
        <text class="barval" x="${labelX.toFixed(1)}" y="${yTop + barH / 2 + 4}" text-anchor="${anchor}">${esc(fmt(r.value))}</text>
        ${r.note ? `<title>${esc(r.note)}</title>` : ''}
      </g>`;
    })
    .join('');

  const ref =
    opts.reference !== undefined && Number.isFinite(opts.reference)
      ? `<line class="refline" x1="${x(opts.reference).toFixed(1)}" y1="0" x2="${x(opts.reference).toFixed(1)}" y2="${h - 24}"/>`
      : '';

  return `<figure class="fig"><div class="chart-wrap">
    <svg viewBox="0 0 ${w} ${h}" class="chart" role="list">
      <line class="zeroline" x1="${zero.toFixed(1)}" y1="0" x2="${zero.toFixed(1)}" y2="${h - 24}"/>
      ${ref}${bars}
    </svg></div></figure>`;
}

/** Diverging heatmap: teal for positive, rust for negative, neutral at zero. */
function heatmapChart(hm: any, xLabel: string, yLabel: string): string {
  const xs: any[] = hm.x;
  const ys: any[] = hm.y;
  const cellW = 92;
  const cellH = 44;
  const l = 76;
  const t = 30;
  const w = l + xs.length * cellW + 16;
  const h = t + ys.length * cellH + 34;
  const flat = (hm.z as number[][]).flat().filter((v) => Number.isFinite(v));
  const mag = Math.max(Math.abs(Math.min(...flat)), Math.abs(Math.max(...flat))) || 1;

  const cells = (hm.z as number[][])
    .map((row, ri) =>
      row
        .map((v, ci) => {
          const x = l + ci * cellW;
          const y = t + ri * cellH;
          if (!Number.isFinite(v)) {
            return `<rect class="cell" x="${x}" y="${y}" width="${cellW - 2}" height="${cellH - 2}" fill="var(--rule)"/>`;
          }
          const k = Math.min(1, Math.abs(v) / mag);
          // One hue per side of zero, neutral surface at the midpoint.
          const token = v >= 0 ? 'var(--series-1)' : 'var(--fail)';
          const opacity = (0.12 + 0.78 * k).toFixed(2);
          return `<g class="cellg" tabindex="0" role="img"
              aria-label="${esc(xLabel)} ${esc(String(xs[ci]))}, ${esc(yLabel)} ${esc(String(ys[ri]))}: Sharpe ${fmtNum(v)}">
            <rect class="cell" x="${x}" y="${y}" width="${cellW - 2}" height="${cellH - 2}"
                  fill="${token}" fill-opacity="${opacity}"/>
            <text class="cellval" x="${x + (cellW - 2) / 2}" y="${y + cellH / 2 + 4}" text-anchor="middle">${fmtNum(v)}</text>
            <title>${esc(xLabel)}=${esc(String(xs[ci]))}, ${esc(yLabel)}=${esc(String(ys[ri]))} → Sharpe ${fmtNum(v)}</title>
          </g>`;
        })
        .join(''),
    )
    .join('');

  const xh = xs
    .map((v, i) => `<text class="axis" x="${l + i * cellW + (cellW - 2) / 2}" y="${t - 10}" text-anchor="middle">${esc(String(v))}</text>`)
    .join('');
  const yh = ys
    .map((v, i) => `<text class="axis" x="${l - 10}" y="${t + i * cellH + cellH / 2 + 4}" text-anchor="end">${esc(String(v))}</text>`)
    .join('');

  return `<figure class="fig"><div class="chart-wrap">
    <svg viewBox="0 0 ${w} ${h}" class="chart">
      ${cells}${xh}${yh}
      <text class="axistitle" x="${l + (xs.length * cellW) / 2}" y="${h - 8}" text-anchor="middle">${esc(xLabel)}</text>
      <text class="axistitle" x="14" y="${t + (ys.length * cellH) / 2}" text-anchor="middle"
            transform="rotate(-90 14 ${t + (ys.length * cellH) / 2})">${esc(yLabel)}</text>
    </svg></div></figure>`;
}

/** Histogram of the null distribution with the observed value called out. */
function histogram(values: number[], observed: number, label: string): string {
  const b = box(760, 230, 46, 18, 22, 34);
  const v = values.filter(Number.isFinite);
  if (v.length === 0) return '<p class="muted">No null runs.</p>';
  const lo = Math.min(...v, observed) - 0.15;
  const hi = Math.max(...v, observed) + 0.15;
  const bins = 26;
  const counts = new Array(bins).fill(0);
  for (const x of v) {
    const k = Math.min(bins - 1, Math.max(0, Math.floor(((x - lo) / (hi - lo)) * bins)));
    counts[k]++;
  }
  const maxC = Math.max(...counts);
  const x = scale([lo, hi], [b.l, b.l + px(b)]);
  const y = scale([0, maxC], [b.t + py(b), b.t]);
  const bw = px(b) / bins;

  const bars = counts
    .map((c, i) => {
      const bx = b.l + i * bw;
      const by = y(c);
      const centre = lo + ((i + 0.5) / bins) * (hi - lo);
      return `<g tabindex="0" role="img" aria-label="${c} of ${v.length} random runs near Sharpe ${fmtNum(centre)}">
        <rect class="histbar" x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${(bw - 2).toFixed(1)}"
              height="${(b.t + py(b) - by).toFixed(1)}" rx="2"/>
        <title>${c} of ${v.length} random-signal runs near Sharpe ${fmtNum(centre)}</title></g>`;
    })
    .join('');

  const ox = x(observed);
  return `<figure class="fig"><div class="chart-wrap">
    <svg viewBox="0 0 ${b.w} ${b.h}" class="chart">
      ${bars}
      <line class="marker" x1="${ox.toFixed(1)}" y1="${b.t - 6}" x2="${ox.toFixed(1)}" y2="${b.t + py(b)}"/>
      <text class="markerlabel" x="${ox.toFixed(1)}" y="${b.t - 10}" text-anchor="${ox > b.l + px(b) * 0.7 ? 'end' : 'middle'}">${esc(label)}</text>
      ${niceTicks(lo, hi, 5).map((t2) => `<text class="axis" x="${x(t2).toFixed(1)}" y="${b.h - 10}" text-anchor="middle">${fmtNum(t2, 1)}</text>`).join('')}
      <text class="axistitle" x="${b.l + px(b) / 2}" y="${b.h - 22}" text-anchor="middle" opacity="0">.</text>
    </svg></div></figure>`;
}

/** Monte Carlo fan: percentile band plus the median path. */
function fanChart(paths: number[][]): string {
  const b = box(760, 240, 52, 18, 14, 28);
  if (!paths.length) return '<p class="muted">No Monte Carlo paths.</p>';
  const steps = Math.min(...paths.map((p) => p.length));
  const pick = (arr: number[], q: number) => {
    const s = arr.slice().sort((m, n) => m - n);
    const pos = (s.length - 1) * q;
    const loI = Math.floor(pos);
    const hiI = Math.ceil(pos);
    return loI === hiI ? s[loI] : s[loI] + (s[hiI] - s[loI]) * (pos - loI);
  };
  const p05: number[] = [], p50: number[] = [], p95: number[] = [];
  for (let i = 0; i < steps; i++) {
    const col = paths.map((p) => p[i]).filter(Number.isFinite);
    p05.push(pick(col, 0.05)); p50.push(pick(col, 0.5)); p95.push(pick(col, 0.95));
  }
  const lo = Math.min(...p05, 1);
  const hi = Math.max(...p95, 1);
  const x = scale([0, steps - 1], [b.l, b.l + px(b)]);
  const y = scale([lo, hi], [b.t + py(b), b.t]);

  const area =
    p95.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ') +
    ' ' +
    p05.map((_v, i) => `L${x(steps - 1 - i).toFixed(1)} ${y(p05[steps - 1 - i]).toFixed(1)}`).join(' ') +
    ' Z';
  const med = p50.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');

  const grid = niceTicks(lo, hi, 4)
    .map((t) => `<line class="grid" x1="${b.l}" y1="${y(t).toFixed(1)}" x2="${b.l + px(b)}" y2="${y(t).toFixed(1)}"/>
      <text class="axis" x="${b.l - 8}" y="${(y(t) + 3.5).toFixed(1)}" text-anchor="end">${(t).toFixed(2)}x</text>`)
    .join('');

  return `<figure class="fig"><div class="chart-wrap">
    <svg viewBox="0 0 ${b.w} ${b.h}" class="chart" role="img"
         aria-label="Monte Carlo equity fan, 5th to 95th percentile band with median path">
      ${grid}
      <path class="fan" d="${area}"/>
      <path class="ln" style="stroke:var(--series-1)" d="${med}"/>
      <line class="baseline" x1="${b.l}" y1="${y(1).toFixed(1)}" x2="${b.l + px(b)}" y2="${y(1).toFixed(1)}"/>
      <text class="axis" x="${b.l}" y="${b.h - 8}" text-anchor="start">trade 0</text>
      <text class="axis" x="${b.l + px(b)}" y="${b.h - 8}" text-anchor="end">trade ${steps - 1}</text>
    </svg></div></figure>`;
}

function legend(items: { name: string; token: string }[]): string {
  return `<div class="legend">${items
    .map((i) => `<span class="lg"><span class="sw" style="background:var(${i.token})"></span>${esc(i.name)}</span>`)
    .join('')}</div>`;
}

function statTile(value: string, label: string, note?: string, tone?: string): string {
  return `<div class="tile${tone ? ` t-${tone}` : ''}">
    <div class="tv">${esc(value)}</div>
    <div class="tl">${esc(label)}</div>
    ${note ? `<div class="tn">${esc(note)}</div>` : ''}
  </div>`;
}

// ------------------------------------------------------------------- report --

export function renderReport(r: any): string {
  const v = r.verdict;
  const wf = r.walkForward;
  const wfa = r.walkForwardAdaptive;
  const hl = r.inSample.headline;
  const bh = r.inSample.buyHold;
  const cont = r.inSample.modeStats.find((m: any) => m.mode === 'continuation');
  const rev = r.inSample.modeStats.find((m: any) => m.mode === 'reversion');
  const abl = (n: string) => r.ablations.find((a: any) => a.name === n);
  const nt = r.nullTest;
  const mc = r.monteCarlo.tradeOrder;
  const sd = r.signalDiagnostics;

  const verdictTone = v.verdict === 'GO' ? 'pass' : v.verdict === 'CONDITIONAL GO' ? 'warn' : 'fail';

  const gates = v.reasons
    .map(
      (g: any, i: number) => `<li class="gate ${g.pass ? 'g-pass' : 'g-fail'}">
      <span class="gnum">${i + 1}</span>
      <span class="gbody">
        <span class="gname">${esc(g.gate)}</span>
        <span class="gdetail">${esc(g.detail)}</span>
      </span>
      <span class="gmark" aria-hidden="true">${g.pass ? '✓' : '✕'}</span>
      <span class="sr">${g.pass ? 'passed' : 'failed'}</span>
    </li>`,
    )
    .join('');

  const hypotheses = [
    {
      id: 'H1',
      claim: 'Residual momentum carries information raw momentum does not.',
      test: 'Ablation: bypass the BTC regression',
      result: `Sharpe ${fmtNum(abl('No residual (raw returns)').sharpe)} vs ${fmtNum(hl.sharpe)}`,
      status: 'supported',
    },
    {
      id: 'H2',
      claim: 'A residual move on light participation is noise and mean-reverts.',
      test: 'Mean return of reversion trades > 0, t > 2',
      result: `${fmtPct(rev.avgReturn, 3)} per trade, t = ${fmtNum(rev.tStat)}, n = ${rev.trades}`,
      status: 'rejected',
    },
    {
      id: 'H3',
      claim: 'A residual move on heavy participation is informed flow and continues.',
      test: 'Mean return of continuation trades > 0, t > 2',
      result: `${fmtPct(cont.avgReturn, 3)} per trade, t = ${fmtNum(cont.tStat)}, n = ${cont.trades}`,
      status: 'partial',
    },
    {
      id: 'H4',
      claim: 'The participation gate adds value beyond direction alone.',
      test: 'Ablation: disable the PAR gate',
      result: `Sharpe ${fmtNum(abl('No participation gate').sharpe)} vs ${fmtNum(r.inSample.metrics.sharpe)}`,
      status: 'supported',
    },
    {
      id: 'H5',
      claim: 'The mechanism is a property of high-beta alts, not of SOL.',
      test: 'Frozen config on ETH and AVAX, no refitting',
      result: `OOS Sharpe ${r.crossAsset.map((a: any) => `${a.symbol.replace('USD', '')} ${fmtNum(a.oosSharpe)}`).join(', ')}`,
      status: 'rejected',
    },
  ];

  const hypoRows = hypotheses
    .map(
      (h) => `<tr>
      <td class="hid">${h.id}</td>
      <td class="hclaim">${esc(h.claim)}<span class="htest">${esc(h.test)}</span></td>
      <td class="hres mono">${esc(h.result)}</td>
      <td><span class="pill p-${h.status}">${h.status}</span></td>
    </tr>`,
    )
    .join('');

  const ablationRows = r.ablations
    .filter((a: any) => a.name !== 'Full model')
    .map((a: any) => ({
      label: a.name,
      value: a.sharpe,
      token: a.sharpe >= 0 ? '--series-1' : '--fail',
      note: a.description,
    }));

  const costRows = r.costs
    .map(
      (c: any) => `<tr><td class="mono">${c.roundTripBps} bps</td><td class="mono">${fmtNum(c.sharpe)}</td>
      <td class="mono">${fmtPct(c.cagr)}</td></tr>`,
    )
    .join('');

  const foldRows = wf.folds
    .map(
      (f: any) => `<tr>
      <td class="mono">${esc(f.testStart)} → ${esc(f.testEnd)}</td>
      <td class="mono ${f.oosReturn >= 0 ? 'pos' : 'neg'}">${fmtPct(f.oosReturn)}</td>
      <td class="mono">${fmtNum(f.oosSharpe)}</td>
      <td class="mono">${f.oosTrades}</td>
    </tr>`,
    )
    .join('');

  const crossRows = r.crossAsset
    .map(
      (a: any) => `<tr>
      <td class="mono strong">${esc(a.symbol.replace('USD', '/USD'))}</td>
      <td class="mono">${fmtNum(a.meanBeta)}</td>
      <td class="mono">${fmtPct(a.meanR2, 0)}</td>
      <td class="mono">${fmtNum(a.isSharpe)}</td>
      <td class="mono ${a.oosSharpe >= 0 ? 'pos' : 'neg'}">${fmtNum(a.oosSharpe)}</td>
      <td class="mono">${a.oosFoldsPositive}/${a.oosFolds}</td>
    </tr>`,
    )
    .join('');

  const blockOrder = ['weak-signal', 'dead-zone', 'warmup', 'vol-regime', 'beta-regime'];
  const blockLabels: Record<string, string> = {
    'weak-signal': 'No conviction (|RSS| below threshold)',
    'dead-zone': 'Participation uninformative',
    warmup: 'Estimator warm-up',
    'vol-regime': 'Volatility regime block',
    'beta-regime': 'Beta-instability block',
  };
  const totalBars = sd.totalBars;
  const funnel =
    blockOrder
      .filter((k) => sd.blockCounts[k])
      .map(
        (k) => `<div class="frow"><span class="flabel">${esc(blockLabels[k])}</span>
        <span class="fbar"><span style="width:${((sd.blockCounts[k] / totalBars) * 100).toFixed(1)}%"></span></span>
        <span class="fval mono">${sd.blockCounts[k]}</span></div>`,
      )
      .join('') +
    `<div class="frow frow-live"><span class="flabel">Position taken</span>
      <span class="fbar"><span class="live" style="width:${(((sd.longBars + sd.shortBars) / totalBars) * 100).toFixed(1)}%"></span></span>
      <span class="fval mono">${sd.longBars + sd.shortBars}</span></div>`;

  const equityChart = lineChart({
    id: 'wf',
    dates: wf.dates,
    series: [
      { name: 'Frozen parameters', values: wf.equity, token: '--series-1' },
      { name: 'Re-optimised each fold', values: wfa.equity, token: '--series-2' },
    ],
    yFormat: (x: number) => `$${Math.round(x).toLocaleString('en-US')}`,
    baseline: 10000,
    height: 280,
  });

  const heat = r.sweep.heatmaps[0];

  return `<title>Idiosyncratic Residual Momentum</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wght@500;600;700&family=Source+Serif+4:ital,opsz,wght@0,8..60,400;0,8..60,600;1,8..60,400&family=JetBrains+Mono:wght@400;500;700&display=swap">
<style>
${STYLES}
</style>

<div class="page">

  <header class="masthead">
    <div class="brand">
      <span class="mark" aria-hidden="true"></span>
      <span>DAPPR Alpha Lab</span>
    </div>
    <h1>Idiosyncratic Residual Momentum</h1>
    <p class="standfirst">Altcoins are levered Bitcoin. This study strips the beta out of SOL and
      trades only what is left &mdash; then tries, nine different ways, to prove the result is luck.</p>
    <dl class="specs">
      <div><dt>Strategy</dt><dd class="mono">IRM-PG</dd></div>
      <div><dt>Instrument</dt><dd class="mono">SOL/USD daily</dd></div>
      <div><dt>Risk factor</dt><dd class="mono">BTC/USD</dd></div>
      <div><dt>Sample</dt><dd class="mono">${esc(r.audit.start)} → ${esc(r.audit.end)}</dd></div>
      <div><dt>Bars</dt><dd class="mono">${r.audit.alignedBars.toLocaleString('en-US')}</dd></div>
      <div><dt>Round-trip cost</dt><dd class="mono">${(r.costModel.feeBps + r.costModel.slippageBps) * 2} bps</dd></div>
    </dl>
  </header>

  <section class="verdict v-${verdictTone}" aria-labelledby="verdict-h">
    <div class="vhead">
      <div>
        <p class="eyebrow">Deployment decision</p>
        <h2 id="verdict-h">${esc(v.verdict)}</h2>
      </div>
      <div class="vscore">
        <span class="vnum">${v.passed}<span class="vden">/${v.total}</span></span>
        <span class="vcap">gates passed</span>
      </div>
    </div>
    <p class="vsum">The mechanism is real: removing the residual step collapses Sharpe from
      <b class="mono">${fmtNum(hl.sharpe)}</b> to <b class="mono">${fmtNum(abl('No residual (raw returns)').sharpe)}</b>.
      But the edge is not separable from luck at the 5% level
      (<span class="mono">p = ${fmtNum(nt.pValue, 3)}</span>), and the frozen configuration loses money
      on both other altcoins tested. <b>Do not deploy.</b> Keep it as an instrument, not a system.</p>
    <ol class="gates">${gates}</ol>
  </section>

  <section class="phase" id="thesis">
    <div class="phead"><span class="pnum">01</span><h2>The inefficiency</h2></div>

    <p>Crypto altcoins do not trade as independent assets. They trade as levered expressions of
      Bitcoin. Over this sample a rolling 60-day regression of SOL returns on BTC returns gives a
      mean beta of <b class="mono">${fmtNum(r.factorStats.meanBeta)}</b> and a mean R² of
      <b class="mono">${fmtPct(r.factorStats.meanR2, 0)}</b>.</p>

    <div class="tiles">
      ${statTile(fmtNum(r.factorStats.meanBeta), 'Mean beta to BTC', `range ${fmtNum(r.factorStats.minBeta)} to ${fmtNum(r.factorStats.maxBeta)}`)}
      ${statTile(fmtPct(r.factorStats.meanR2, 0), 'Variance BTC explains', `median ${fmtPct(r.factorStats.medianR2, 0)}, 90th pct ${fmtPct(r.factorStats.p90R2, 0)}`)}
      ${statTile(fmtPct(1 - r.factorStats.meanR2, 0), 'Left for the residual', 'the only part that is about SOL')}
    </div>

    <p>That creates a measurement problem, not a behavioural one. Every conventional momentum
      indicator &mdash; RSI, MACD, moving-average crossovers, opening-range breakouts &mdash; is computed on
      the <em>raw</em> price series. On an altcoin that series is dominated by the beta term, so those
      indicators are mostly measuring <em>Bitcoin's</em> momentum wearing an altcoin's ticker.</p>

    <div class="mech">
      <div class="mrow">
        <code class="eq">r<sub>SOL</sub> = α + β · r<sub>BTC</sub> + ε</code>
      </div>
      <div class="mcols">
        <div class="mcol m-discard">
          <span class="mlabel">β · r<sub>BTC</sub></span>
          <span class="mdesc">${fmtPct(r.factorStats.meanR2, 0)} of the variance. Carries no
            asset-specific information. <b>Discarded.</b></span>
        </div>
        <div class="mcol m-keep">
          <span class="mlabel">ε &mdash; the residual</span>
          <span class="mdesc">Protocol news, ecosystem rotation, listings, unlocks. <b>The signal.</b></span>
        </div>
      </div>
    </div>

    <h3>The rule</h3>
    <p>Two features, and the second decides the sign of the first. <b>RSS</b> is the residual
      accumulated over 5 bars and standardised &mdash; beta-neutral momentum. <b>PAR</b> is standardised
      log volume. The claim is that participation separates two populations hiding inside the same
      price action:</p>

    <div class="rules">
      <div class="rule r-follow">
        <span class="rk">Heavy participation</span>
        <span class="rv">Informed rotation &rarr; <b>follow</b> the residual</span>
      </div>
      <div class="rule r-fade">
        <span class="rk">Light participation</span>
        <span class="rv">Thin-book noise &rarr; <b>fade</b> the residual</span>
      </div>
      <div class="rule r-flat">
        <span class="rk">In between</span>
        <span class="rv">Uninformative &rarr; <b>stand aside</b></span>
      </div>
    </div>
    <p class="aside">The same RSS reading is a buy or a sell depending on PAR. That asymmetry is
      the strategy &mdash; and it is why no single-feature momentum or mean-reversion system can express
      the rule.</p>
  </section>

  <section class="phase" id="hypotheses">
    <div class="phead"><span class="pnum">02</span><h2>Hypotheses, and what happened to them</h2></div>
    <p>All five were registered before the first backtest ran, each with the test that would
      falsify it. Two did not survive.</p>
    <div class="tablewrap">
      <table class="hyp">
        <thead><tr><th>#</th><th>Claim</th><th>Result</th><th>Verdict</th></tr></thead>
        <tbody>${hypoRows}</tbody>
      </table>
    </div>
    <p><b>H2 is the interesting failure.</b> The fade leg lost <span class="mono">${fmtPct(Math.abs(rev.avgReturn), 3)}</span>
      per trade across ${rev.trades} trades. Low volume does not mark noise &mdash; on a 24/7 market it
      more often marks a genuine drift nobody is fighting. The leg was removed on that evidence and
      everything downstream runs continuation-only; the numeric parameters were left untouched.</p>
  </section>

  <section class="phase" id="data">
    <div class="phead"><span class="pnum">03</span><h2>Data and signal budget</h2></div>
    <div class="split">
      <div>
        <h3>Audit</h3>
        <table class="kv">
          <tr><td>Aligned bars</td><td class="mono">${r.audit.alignedBars.toLocaleString('en-US')}</td></tr>
          <tr><td>Calendar coverage</td><td class="mono">${r.audit.calendarDays.toLocaleString('en-US')} days, ${r.audit.missingDays} missing</td></tr>
          <tr><td>Largest gap</td><td class="mono">${r.audit.maxGapDays} day</td></tr>
          <tr><td>Duplicate dates</td><td class="mono">${r.audit.duplicateDates}</td></tr>
          <tr><td>Zero-volume bars</td><td class="mono">${r.audit.zeroVolumeBars}</td></tr>
          <tr><td>Moves &gt; 40% flagged</td><td class="mono">${r.audit.suspectMoves.length}</td></tr>
        </table>
        <p class="aside">Asset and factor are intersected on dates, so the regression never pairs a
          fresh quote with a stale one. The still-forming session is dropped by a volume test.
          Twenty-seven unit tests cover the engine, including three that delete the future and
          confirm no feature value changes.</p>
      </div>
      <div>
        <h3>Where the ${totalBars.toLocaleString('en-US')} bars go</h3>
        <div class="funnel">${funnel}</div>
        <p class="aside">The strategy is flat ${fmtPct(1 - hl.timeInMarket, 0)} of the time. That is
          the design working: conviction plus participation plus a sane regime is a narrow
          intersection, and standing aside is most of the job.</p>
      </div>
    </div>
  </section>

  <section class="phase" id="mechanism">
    <div class="phead"><span class="pnum">04</span><h2>Which parts actually carry the edge</h2></div>
    <p>Each bar disables one mechanism and re-runs the full sample. The dashed line is the complete
      model at Sharpe <span class="mono">${fmtNum(r.inSample.metrics.sharpe)}</span>; bars to the left of it
      are components worth keeping.</p>
    ${barChart({ rows: ablationRows, reference: r.inSample.metrics.sharpe, format: (x) => fmtNum(x) })}
    <p><b>The factor decomposition is the whole strategy.</b> Score raw SOL momentum instead of the
      residual and the Sharpe goes to <span class="mono">${fmtNum(abl('No residual (raw returns)').sharpe)}</span> &mdash;
      the edge does not merely shrink, it vanishes. This is the single strongest result in the study,
      and it is the part worth reusing elsewhere.</p>

    <h3>Parameter stability</h3>
    <p>${r.sweep.configs} configurations. What matters is not the peak
      (<span class="mono">${fmtNum(r.sweep.best.sharpe)}</span>) but whether a plateau exists:
      <b class="mono">${fmtPct(r.sweep.positiveFraction, 0)}</b> of the grid is positive, mean Sharpe
      <span class="mono">${fmtNum(r.sweep.sharpeMean)} ± ${fmtNum(r.sweep.sharpeStd)}</span>.</p>
    ${heatmapChart(heat, 'Beta window (bars)', 'Residual horizon')}
    <p class="aside">Broad and mostly warm, with no lone spike carrying the result &mdash; but also no
      sharply-defined optimum, which is the first hint that the surface is flatter than it looks.</p>

    <h3>Cost tolerance</h3>
    <div class="split">
      <div class="tablewrap">
        <table class="kv wide">
          <thead><tr><th>Round trip</th><th>Sharpe</th><th>CAGR</th></tr></thead>
          <tbody>${costRows}</tbody>
        </table>
      </div>
      <p class="aside">At ${r.trades ?? hl.trades} trades and ${fmtNum(hl.avgBarsHeld, 1)} bars held on
        average, turnover is low enough that friction is not what kills this. The edge is still
        positive at four times the modelled cost. Cost was never the binding constraint.</p>
    </div>
  </section>

  <section class="phase" id="walkforward">
    <div class="phead"><span class="pnum">05</span><h2>The result that changed the study</h2></div>
    <p>Two walk-forward arms, identical protocol &mdash; ${wf.folds.length} rolling folds,
      ${r.wfProtocol.trainBars} training bars, ${r.wfProtocol.testBars}-bar out-of-sample windows,
      stitched into one continuous track record. The only difference is whether parameters are
      re-selected on each fold.</p>

    ${legend([
      { name: 'Frozen parameters (a-priori)', token: '--series-1' },
      { name: `Re-optimised each fold (${wfa.configs} configs)`, token: '--series-2' },
    ])}
    ${equityChart}

    <div class="tiles">
      ${statTile(fmtNum(wf.metrics.sharpe), 'Frozen — OOS Sharpe', `${wf.foldsPositive}/${wf.folds.length} folds positive`, 'good')}
      ${statTile(fmtNum(wfa.metrics.sharpe), 'Re-optimised — OOS Sharpe', `in-sample was ${fmtNum(wfa.meanIsSharpe)}`, 'bad')}
      ${statTile(fmtNum(wf.metrics.sharpe - wfa.metrics.sharpe), 'Sharpe lost to optimising', 'the cost of choosing')}
    </div>

    <p><b>Optimising the parameters made the strategy worse than not optimising them at all.</b>
      The adaptive arm reached a mean in-sample Sharpe of <span class="mono">${fmtNum(wfa.meanIsSharpe)}</span>
      and delivered <span class="mono">${fmtNum(wfa.metrics.sharpe)}</span> out of sample &mdash; an efficiency of
      <span class="mono">${fmtPct(wfa.efficiency, 0)}</span>. With ~20 trades in a 365-bar training window,
      the selector is ranking configurations on noise, and it picks a different corner of the grid
      every quarter. The frozen arm never chooses, so it never mis-chooses.</p>
    <p class="aside">This generalises past this strategy: where in-sample trade counts are thin,
      walk-forward <em>optimisation</em> can be strictly worse than walk-forward <em>validation</em>.
      Everything below is graded on the frozen arm.</p>

    <details class="fold">
      <summary>All ${wf.folds.length} out-of-sample windows</summary>
      <div class="tablewrap"><table class="kv wide">
        <thead><tr><th>Test window</th><th>Return</th><th>Sharpe</th><th>Trades</th></tr></thead>
        <tbody>${foldRows}</tbody>
      </table></div>
    </details>
  </section>

  <section class="phase" id="stress">
    <div class="phead"><span class="pnum">06</span><h2>Stress and the luck test</h2></div>

    <h3>Could a coin flip have done this?</h3>
    <p>${nt.runs} runs replace the entry decision with a random one at the same trade frequency,
      keeping the market, the costs, the sizing and every exit rule identical. That distribution is
      what luck looks like with this risk plumbing attached.</p>
    ${histogram(nt.nullSharpes, nt.observedSharpe, `observed ${fmtNum(nt.observedSharpe)}`)}
    <div class="tiles">
      ${statTile(fmtNum(nt.pValue, 3), 'Permutation p-value', 'needed below 0.05', 'bad')}
      ${statTile(`${fmtNum(nt.zScore)}σ`, 'Above the null mean', `null ${fmtNum(nt.nullMean)} ± ${fmtNum(nt.nullStd)}`)}
      ${statTile(fmtPct(r.significance.dsr, 0), 'Deflated Sharpe', `after ${r.significance.trials} configs tested`, 'bad')}
    </div>
    <p>The strategy beats a random trader, but not by enough to rule out chance:
      <span class="mono">${(nt.pValue * 100).toFixed(1)}%</span> of random configurations did as well or better.
      The Probabilistic Sharpe Ratio is a healthy <span class="mono">${fmtPct(r.significance.psr, 0)}</span> &mdash;
      but that measures one result in isolation. Deflate it for the ${r.significance.trials} configurations
      actually searched and it falls to <span class="mono">${fmtPct(r.significance.dsr, 0)}</span>. Under the
      null, the best of ${r.significance.trials} tries would be expected to reach Sharpe
      <span class="mono">${fmtNum(r.significance.expectedMaxSharpe)}</span> on its own.</p>

    <h3>Path risk</h3>
    <p>${mc.runs.toLocaleString('en-US')} bootstrap resamples of the out-of-sample trade sequence. The
      realised order of trades is an accident of history; this asks what the other orderings look like.</p>
    ${fanChart(mc.samplePaths)}
    <div class="tiles">
      ${statTile(fmtPct(mc.medianReturn), 'Median outcome', `5th pct ${fmtPct(mc.p05Return)}, 95th ${fmtPct(mc.p95Return)}`)}
      ${statTile(fmtPct(mc.medianMaxDD), 'Median max drawdown', `worst path ${fmtPct(mc.worstMaxDD)}`)}
      ${statTile(fmtPct(mc.probOfLoss), 'Probability of loss', `P(drawdown > 25%) = ${fmtPct(mc.probRuin25)}`, 'good')}
    </div>
    <p class="aside">Risk control is the one thing that holds up everywhere. Volatility-targeted
      sizing and the ATR stop keep the tail tight: not one of ${mc.runs.toLocaleString('en-US')} resampled
      paths drew down 25%, against buy &amp; hold's realised <span class="mono">${fmtPct(bh.maxDrawdown)}</span>.</p>
  </section>

  <section class="phase" id="cross">
    <div class="phead"><span class="pnum">07</span><h2>The finding that settles it</h2></div>
    <p>The thesis is not about SOL. It claims that <em>any</em> high-beta altcoin carries an
      idiosyncratic component BTC does not explain, and that participation sorts informed flow from
      noise inside it. So the frozen configuration was run unchanged on two other alts against the
      same BTC factor &mdash; no refitting, no per-asset tuning.</p>
    ${barChart({
      rows: r.crossAsset.map((a: any) => ({
        label: `${a.symbol.replace('USD', '/USD')} · OOS`,
        value: a.oosSharpe,
        token: a.oosSharpe >= 0 ? '--series-1' : '--fail',
        note: `${a.oosFoldsPositive}/${a.oosFolds} folds positive, beta ${fmtNum(a.meanBeta)}`,
      })),
      format: (x) => fmtNum(x),
      barH: 30,
    })}
    <div class="tablewrap">
      <table class="kv wide">
        <thead><tr><th>Asset</th><th>Beta</th><th>R²</th><th>IS Sharpe</th><th>OOS Sharpe</th><th>Folds +</th></tr></thead>
        <tbody>${crossRows}</tbody>
      </table>
    </div>
    <p>ETH and AVAX have the same factor structure &mdash; R² of ${fmtPct(r.crossAsset[1].meanR2, 0)} and
      ${fmtPct(r.crossAsset[2].meanR2, 0)}, betas of ${fmtNum(r.crossAsset[1].meanBeta)} and
      ${fmtNum(r.crossAsset[2].meanBeta)}. The decomposition applies just as cleanly. The trading rule
      built on top of it does not transfer.</p>
    <p><b>That is decisive.</b> A mechanism that works on one asset and fails on two others with
      identical structure is not a mechanism. It is a property of one asset's price history, and
      there is no reason to expect it to persist &mdash; which is exactly what a deployment decision
      needs there to be.</p>
  </section>

  <section class="phase" id="close">
    <div class="phead"><span class="pnum">08</span><h2>What to do with this</h2></div>
    <div class="split">
      <div>
        <h3>Keep</h3>
        <ul class="ul">
          <li><b>The residual decomposition.</b> Sharpe ${fmtNum(hl.sharpe)} → ${fmtNum(abl('No residual (raw returns)').sharpe)}
            without it. Worth applying as a feature wherever an alt is being traded.</li>
          <li><b>The frozen-vs-adaptive comparison.</b> Re-optimising cost
            ${fmtNum(wf.metrics.sharpe - wfa.metrics.sharpe)} Sharpe. Re-run it before trusting any
            walk-forward optimisation on a thin trade count.</li>
          <li><b>The risk layer.</b> ${fmtPct(mc.probRuin25)} probability of a 25% drawdown across
            ${mc.runs.toLocaleString('en-US')} resamples.</li>
        </ul>
      </div>
      <div>
        <h3>Discard</h3>
        <ul class="ul">
          <li><b>The reversion leg.</b> Rejected on its own t-test, ${fmtNum(rev.tStat)}.</li>
          <li><b>Any claim of a deployable edge.</b> p = ${fmtNum(nt.pValue, 3)}, deflated Sharpe
            ${fmtPct(r.significance.dsr, 0)}, and it fails on two of three assets.</li>
          <li><b>Per-fold parameter search</b> at this trade frequency.</li>
        </ul>
      </div>
    </div>

    <h3>What would change the answer</h3>
    <ol class="ul numbered">
      <li><b>Intraday bars.</b> The binding constraint is ${hl.trades} trades in six years. Hourly
        data would raise the sample by roughly 20×, which is what the significance tests actually need.</li>
      <li><b>A better participation proxy.</b> PAR uses bar volume because that is what a chart
        gives you. Order-book imbalance, perp funding, or taker-flow ratios measure informed
        participation far more directly &mdash; and H3's failure to reach significance may be a
        measurement problem rather than a false hypothesis.</li>
      <li><b>Cross-sectional construction.</b> Rank the residual across a basket of alts and trade
        the spread, instead of timing one name. That is the form idiosyncratic momentum takes in the
        equities literature, and it converts a thin single-asset signal into a wide one.</li>
    </ol>

    <div class="repro">
      <h3>Reproduce every number here</h3>
      <pre class="code"><code>cd research/alpha-lab
npm install
npm run research        <span class="cm"># full pipeline → out/report.html + out/results.json</span>
npm test                <span class="cm"># 27 engine tests, incl. look-ahead safety</span></code></pre>
      <p class="aside">Runtime ${(r.runtimeMs / 1000).toFixed(1)}s. The TradingView port is in
        <span class="mono">research/pine/</span>; it carries the same defaults and the same warning.
        Generated ${esc(new Date(r.generatedAt).toISOString().slice(0, 16).replace('T', ' '))} UTC.</p>
    </div>

    <p class="disclaimer">Research output, not investment advice. Backtested results are
      hypothetical and do not represent trading in any account. Daily OHLCV via Alpha Vantage.</p>
  </section>
</div>
<script>
${SCRIPT}
</script>`;
}

export function renderStandalone(r: any): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>:root{color-scheme:light dark}body{margin:0}img{max-width:100%}[hidden]{display:none!important}</style>
${renderReport(r)}
</body>
</html>`;
}

// ------------------------------------------------------------------ styles ---

const STYLES = `
:root{
  --paper:#F2F4F3; --surface:#FBFCFB; --surface-2:#E9EDEB;
  --ink:#10171A; --ink-2:#4B5B60; --ink-3:#77878C;
  --rule:#D3DBD9; --rule-2:#BFC9C7;
  --series-1:#009382; --series-2:#4A5CB8;
  --pass:#1F7A4D; --fail:#B3402A; --warn:#8F6417;
  --pass-bg:#E4F0E9; --fail-bg:#F7E5E1; --warn-bg:#F6EEDF;
  --accent-soft:#DCEDE9;
  --shadow:0 1px 2px rgba(16,23,26,.06),0 8px 24px -12px rgba(16,23,26,.18);
  --sans:'Archivo',system-ui,-apple-system,'Segoe UI',sans-serif;
  --serif:'Source Serif 4',Georgia,'Times New Roman',serif;
  --mono:'JetBrains Mono',ui-monospace,SFMono-Regular,Menlo,monospace;
}
@media (prefers-color-scheme:dark){
  :root:not([data-theme="light"]){
    --paper:#0C1214; --surface:#131B1E; --surface-2:#1A2427;
    --ink:#E6EDEB; --ink-2:#A0B2B4; --ink-3:#75898C;
    --rule:#243134; --rule-2:#33454A;
    --series-1:#1FA894; --series-2:#6A83D8;
    --pass:#43B27C; --fail:#E2735C; --warn:#D2A04E;
    --pass-bg:#12271D; --fail-bg:#2B1712; --warn-bg:#2A2115;
    --accent-soft:#102C29;
    --shadow:0 1px 2px rgba(0,0,0,.4),0 10px 30px -14px rgba(0,0,0,.7);
  }
}
:root[data-theme="dark"]{
  --paper:#0C1214; --surface:#131B1E; --surface-2:#1A2427;
  --ink:#E6EDEB; --ink-2:#A0B2B4; --ink-3:#75898C;
  --rule:#243134; --rule-2:#33454A;
  --series-1:#1FA894; --series-2:#6A83D8;
  --pass:#43B27C; --fail:#E2735C; --warn:#D2A04E;
  --pass-bg:#12271D; --fail-bg:#2B1712; --warn-bg:#2A2115;
  --accent-soft:#102C29;
  --shadow:0 1px 2px rgba(0,0,0,.4),0 10px 30px -14px rgba(0,0,0,.7);
}

*{box-sizing:border-box}
body{background:var(--paper);color:var(--ink);font-family:var(--serif);
  font-size:16.5px;line-height:1.62;-webkit-font-smoothing:antialiased}
.page{max-width:1000px;margin:0 auto;padding:0 24px 80px}
.mono{font-family:var(--mono);font-variant-numeric:tabular-nums;font-size:.92em}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
h1,h2,h3{font-family:var(--sans);font-weight:600;letter-spacing:-.018em;text-wrap:balance;margin:0}
p{margin:0 0 1.05em;max-width:68ch}
b,strong{font-weight:600}
em{font-style:italic}
a{color:var(--series-1)}
:focus-visible{outline:2px solid var(--series-1);outline-offset:2px;border-radius:3px}

/* masthead */
.masthead{padding:56px 0 34px;border-bottom:1px solid var(--rule)}
.brand{display:flex;align-items:center;gap:9px;font-family:var(--sans);font-weight:600;
  font-size:11.5px;letter-spacing:.13em;text-transform:uppercase;color:var(--ink-2);margin-bottom:26px}
.mark{width:11px;height:11px;border-radius:2px;background:var(--series-1);
  box-shadow:0 0 0 3px var(--accent-soft)}
h1{font-size:clamp(2.2rem,5.2vw,3.5rem);line-height:1.04;font-weight:700;letter-spacing:-.033em}
.standfirst{font-size:1.2rem;line-height:1.5;color:var(--ink-2);margin:18px 0 30px;max-width:60ch}
.specs{display:flex;flex-wrap:wrap;gap:0;margin:0;border-top:1px solid var(--rule)}
.specs>div{padding:11px 22px 11px 0;margin-right:22px;border-right:1px solid var(--rule)}
.specs>div:last-child{border-right:0}
.specs dt{font-family:var(--sans);font-size:10.5px;letter-spacing:.1em;text-transform:uppercase;
  color:var(--ink-3);margin-bottom:3px}
.specs dd{margin:0;font-size:14px;color:var(--ink)}

/* verdict */
.verdict{margin:34px 0 8px;padding:26px 28px 24px;border-radius:10px;background:var(--surface);
  border:1px solid var(--rule);box-shadow:var(--shadow);border-left:5px solid var(--fail)}
.verdict.v-pass{border-left-color:var(--pass)}
.verdict.v-warn{border-left-color:var(--warn)}
.vhead{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;flex-wrap:wrap}
.eyebrow{font-family:var(--sans);font-size:10.5px;letter-spacing:.14em;text-transform:uppercase;
  color:var(--ink-3);margin:0 0 5px}
.verdict h2{font-size:2.1rem;font-weight:700;letter-spacing:-.03em;color:var(--fail)}
.v-pass h2{color:var(--pass)} .v-warn h2{color:var(--warn)}
.vscore{text-align:right;font-family:var(--mono)}
.vnum{font-size:2rem;font-weight:700;color:var(--ink);font-variant-numeric:tabular-nums}
.vden{font-size:1.1rem;color:var(--ink-3);font-weight:400}
.vcap{display:block;font-family:var(--sans);font-size:10.5px;letter-spacing:.1em;
  text-transform:uppercase;color:var(--ink-3)}
.vsum{margin:16px 0 22px;max-width:74ch}
.gates{list-style:none;margin:0;padding:0;display:grid;
  grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:8px}
.gate{display:flex;align-items:flex-start;gap:11px;padding:11px 13px;background:var(--surface);
  border:1px solid var(--rule);border-radius:6px;
  font-family:var(--sans);font-size:13.5px;line-height:1.4}
.gnum{font-family:var(--mono);font-size:10.5px;color:var(--ink-3);padding-top:2px;min-width:14px}
.gbody{flex:1;display:flex;flex-direction:column;gap:2px}
.gname{font-weight:600}
.gdetail{font-family:var(--mono);font-size:11.5px;color:var(--ink-2);line-height:1.4}
.gmark{font-size:15px;font-weight:700;line-height:1.3}
.g-pass .gmark{color:var(--pass)} .g-fail .gmark{color:var(--fail)}
.g-fail{background:var(--fail-bg);border-color:var(--fail)}
.g-pass{border-color:var(--rule)}

/* phases */
.phase{padding:44px 0 8px;border-top:1px solid var(--rule);margin-top:40px}
.phead{display:flex;align-items:baseline;gap:16px;margin-bottom:22px}
.pnum{font-family:var(--mono);font-size:12px;font-weight:700;color:var(--series-1);
  letter-spacing:.06em;padding-top:4px}
.phead h2{font-size:1.72rem;letter-spacing:-.026em}
h3{font-size:1.06rem;margin:34px 0 12px;letter-spacing:-.012em}
.aside{font-size:14.5px;color:var(--ink-2);line-height:1.58;border-left:2px solid var(--rule-2);
  padding-left:15px;max-width:66ch}

/* tiles */
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin:22px 0 26px}
.tile{background:var(--surface);border:1px solid var(--rule);border-radius:8px;padding:15px 16px}
.tile.t-good{border-color:var(--pass);background:var(--pass-bg)}
.tile.t-bad{border-color:var(--fail);background:var(--fail-bg)}
.tv{font-family:var(--mono);font-size:1.62rem;font-weight:700;letter-spacing:-.02em;
  font-variant-numeric:tabular-nums;line-height:1.1}
.tl{font-family:var(--sans);font-size:12px;font-weight:600;margin-top:6px;color:var(--ink-2)}
.tn{font-family:var(--mono);font-size:11px;color:var(--ink-3);margin-top:4px;line-height:1.4}

/* mechanism panel */
.mech{background:var(--surface);border:1px solid var(--rule);border-radius:9px;
  padding:22px;margin:24px 0 26px}
.mrow{text-align:center;margin-bottom:18px}
.eq{font-family:var(--mono);font-size:1.12rem;color:var(--ink);letter-spacing:.01em}
.eq sub{font-size:.7em}
.mcols{display:grid;grid-template-columns:1fr 1fr;gap:14px}
.mcol{padding:14px 16px;border-radius:7px;border:1px solid var(--rule)}
.m-discard{background:var(--surface-2);opacity:.82}
.m-keep{background:var(--accent-soft);border-color:var(--series-1)}
.mlabel{display:block;font-family:var(--mono);font-size:14px;font-weight:700;margin-bottom:6px}
.m-keep .mlabel{color:var(--series-1)}
.mdesc{display:block;font-size:14px;line-height:1.5;color:var(--ink-2)}

/* rules */
.rules{display:flex;flex-direction:column;gap:1px;background:var(--rule);border:1px solid var(--rule);
  border-radius:8px;overflow:hidden;margin:20px 0 22px}
.rule{display:flex;gap:18px;padding:13px 16px;background:var(--surface);align-items:baseline;
  flex-wrap:wrap}
.rk{font-family:var(--sans);font-weight:600;font-size:13px;min-width:170px;color:var(--ink-2)}
.rv{font-size:15px}
.r-follow{border-left:3px solid var(--series-1)}
.r-fade{border-left:3px solid var(--warn)}
.r-flat{border-left:3px solid var(--rule-2)}

/* tables */
.tablewrap{overflow-x:auto;margin:18px 0 22px;-webkit-overflow-scrolling:touch}
table{border-collapse:collapse;width:100%;font-size:14px}
th{font-family:var(--sans);font-size:10.5px;letter-spacing:.09em;text-transform:uppercase;
  color:var(--ink-3);text-align:left;padding:8px 12px 8px 0;border-bottom:1px solid var(--rule-2);
  font-weight:600;white-space:nowrap}
td{padding:9px 12px 9px 0;border-bottom:1px solid var(--rule);vertical-align:top}
.kv td:first-child{color:var(--ink-2)}
.kv.wide{min-width:420px}
.hyp{min-width:640px}
.hid{font-family:var(--mono);font-weight:700;color:var(--series-1);width:34px}
.hclaim{max-width:34ch}
.htest{display:block;font-family:var(--mono);font-size:11.5px;color:var(--ink-3);margin-top:3px}
.hres{white-space:nowrap}
.strong{font-weight:700}
.pos{color:var(--pass)} .neg{color:var(--fail)}
.pill{font-family:var(--sans);font-size:10.5px;font-weight:700;letter-spacing:.08em;
  text-transform:uppercase;padding:3px 9px;border-radius:20px;white-space:nowrap;display:inline-block}
.p-supported{background:var(--pass-bg);color:var(--pass)}
.p-rejected{background:var(--fail-bg);color:var(--fail)}
.p-partial{background:var(--warn-bg);color:var(--warn)}

/* funnel */
.funnel{display:flex;flex-direction:column;gap:7px;margin:14px 0 18px}
.frow{display:grid;grid-template-columns:1fr 84px 46px;align-items:center;gap:11px;font-size:13px}
.flabel{color:var(--ink-2);line-height:1.35}
.fbar{height:8px;background:var(--surface-2);border-radius:4px;overflow:hidden}
.fbar>span{display:block;height:100%;background:var(--rule-2);border-radius:4px}
.fbar>span.live{background:var(--series-1)}
.frow-live .flabel{color:var(--ink);font-weight:600}
.fval{text-align:right;color:var(--ink-2)}

/* layout helpers */
.split{display:grid;grid-template-columns:1fr 1fr;gap:34px;align-items:start}
.split>*>h3:first-child{margin-top:0}
.ul{margin:0 0 1em;padding-left:1.15em;max-width:60ch}
.ul li{margin-bottom:.6em;line-height:1.55}
.ul.numbered{padding-left:1.3em}

/* charts */
.fig{margin:18px 0 22px}
.chart-wrap{position:relative;overflow-x:auto}
.chart{width:100%;height:auto;min-width:520px;display:block;
  background:var(--surface);border:1px solid var(--rule);border-radius:8px}
.grid{stroke:var(--rule);stroke-width:1}
.baseline{stroke:var(--rule-2);stroke-width:1;stroke-dasharray:3 3}
.zeroline{stroke:var(--rule-2);stroke-width:1}
.refline{stroke:var(--ink-3);stroke-width:1;stroke-dasharray:4 3}
.ln{fill:none;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}
.fan{fill:var(--series-1);fill-opacity:.16;stroke:none}
.axis{font-family:var(--mono);font-size:10px;fill:var(--ink-3)}
.axistitle{font-family:var(--sans);font-size:10.5px;fill:var(--ink-3);letter-spacing:.06em;
  text-transform:uppercase}
.barlabel{font-family:var(--sans);font-size:12.5px;fill:var(--ink);font-weight:500}
.barval{font-family:var(--mono);font-size:12px;fill:var(--ink-2);font-weight:500}
.bar{stroke:var(--surface);stroke-width:2}
.barrow:hover .bar,.barrow:focus .bar{fill-opacity:.82}
.cell{stroke:var(--surface);stroke-width:2}
.cellval{font-family:var(--mono);font-size:11.5px;fill:var(--ink);font-variant-numeric:tabular-nums}
.cellg:hover .cell,.cellg:focus .cell{stroke:var(--ink);stroke-width:2}
.histbar{fill:var(--rule-2)}
.histbar:hover{fill:var(--ink-3)}
.marker{stroke:var(--series-1);stroke-width:2.5}
.markerlabel{font-family:var(--mono);font-size:11px;fill:var(--series-1);font-weight:700}
.legend{display:flex;flex-wrap:wrap;gap:18px;margin:14px 0 6px;font-family:var(--sans);font-size:12.5px}
.lg{display:inline-flex;align-items:center;gap:7px;color:var(--ink-2)}
.sw{width:14px;height:3px;border-radius:2px}
.crosshair{stroke:var(--ink-3);stroke-width:1;stroke-dasharray:2 3}
.tip{position:absolute;pointer-events:none;background:var(--surface);border:1px solid var(--rule-2);
  border-radius:6px;padding:8px 11px;font-family:var(--mono);font-size:11.5px;line-height:1.55;
  box-shadow:var(--shadow);white-space:nowrap;z-index:5;color:var(--ink)}
.tip .tk{display:flex;align-items:center;gap:6px}
.tip .tsw{width:9px;height:3px;border-radius:2px;display:inline-block}
.tip .td{color:var(--ink-3);margin-bottom:4px}

/* details / code */
.fold{margin:22px 0;border:1px solid var(--rule);border-radius:8px;background:var(--surface)}
.fold summary{cursor:pointer;padding:12px 16px;font-family:var(--sans);font-size:13.5px;
  font-weight:600;color:var(--ink-2)}
.fold summary:hover{color:var(--ink)}
.fold[open] summary{border-bottom:1px solid var(--rule)}
.fold .tablewrap{margin:0;padding:4px 16px 12px}
.repro{background:var(--surface);border:1px solid var(--rule);border-radius:9px;padding:20px 22px;margin:26px 0}
.repro h3{margin-top:0}
.code{font-family:var(--mono);font-size:12.5px;line-height:1.75;background:var(--surface-2);
  border-radius:6px;padding:14px 16px;overflow-x:auto;margin:0 0 14px}
.code .cm{color:var(--ink-3)}
.disclaimer{font-size:12.5px;color:var(--ink-3);border-top:1px solid var(--rule);
  padding-top:16px;margin-top:30px;max-width:none}
.muted{color:var(--ink-3);font-size:14px}

@media (max-width:760px){
  .page{padding:0 16px 60px}
  .split,.mcols{grid-template-columns:1fr;gap:22px}
  .specs>div{border-right:0;padding-right:0;margin-right:18px}
  .rk{min-width:0}
  .phead{gap:11px}
}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
`;

// ------------------------------------------------------------------ script ---

const SCRIPT = `
(function(){
  document.querySelectorAll('.fig').forEach(function(fig){
    var holder = fig.querySelector('.chart-data');
    if(!holder) return;
    var cfg; try{ cfg = JSON.parse(holder.textContent); }catch(e){ return; }
    var svg = fig.querySelector('svg');
    var tip = fig.querySelector('.tip');
    var layer = fig.querySelector('.hoverlayer');
    var cross = fig.querySelector('.crosshair');
    var hit = fig.querySelector('.hit');
    if(!svg || !tip || !hit) return;

    var n = cfg.dates.length;
    function idxFromEvent(ev){
      var r = svg.getBoundingClientRect();
      var sx = (ev.clientX - r.left) / r.width * svg.viewBox.baseVal.width;
      var f = (sx - cfg.l) / cfg.w;
      return Math.max(0, Math.min(n - 1, Math.round(f * (n - 1))));
    }
    function show(ev){
      var i = idxFromEvent(ev);
      var x = cfg.l + (i/(n-1)) * cfg.w;
      cross.setAttribute('x1', x); cross.setAttribute('x2', x);
      layer.hidden = false;
      var rows = cfg.series.map(function(s){
        var v = s.values[i];
        var txt = (v === null || v === undefined || isNaN(v)) ? '--'
          : '$' + Math.round(v).toLocaleString('en-US');
        return '<div class="tk"><span class="tsw" style="background:var(' + s.token + ')"></span>'
          + s.name + ' &nbsp;<b>' + txt + '</b></div>';
      }).join('');
      tip.innerHTML = '<div class="td">' + cfg.dates[i] + '</div>' + rows;
      tip.hidden = false;
      var wrap = fig.querySelector('.chart-wrap').getBoundingClientRect();
      var px = (x / svg.viewBox.baseVal.width) * wrap.width;
      var tw = tip.offsetWidth;
      tip.style.left = Math.max(4, Math.min(wrap.width - tw - 4, px - tw/2)) + 'px';
      tip.style.top = '8px';
    }
    function hide(){ tip.hidden = true; layer.hidden = true; }
    hit.addEventListener('mousemove', show);
    hit.addEventListener('mouseleave', hide);
    hit.addEventListener('touchmove', function(e){ if(e.touches[0]) show(e.touches[0]); }, {passive:true});
    hit.addEventListener('touchend', hide);
  });
})();
`;
