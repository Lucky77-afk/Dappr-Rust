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

import {
  SCRIPT, STYLES, barChart, esc, fanChart, fmtNum, fmtPct, heatmapChart,
  histogram, legend, lineChart, statTile,
} from './reportkit.js';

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
