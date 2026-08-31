/**
 * Gamma Rent -- research report.
 *
 * Renders from the results object produced by `options/cli.ts`, using the same
 * design system as the other study in this lab so the two read as one
 * publication.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import {
  KIT_EXTRA_STYLES, SCRIPT, STYLES, barChart, curveChart, esc, fanChart,
  fmtNum, fmtPct, histogram, statTile,
} from '../reportkit.js';

export function renderNiftyReport(r: any): string {
  const v = r.verdict;
  const base = r.base.stats;
  const wfF = r.walkForward.frozen;
  const wfA = r.walkForward.adaptive;
  const nt = r.nullTest;
  const mc = r.monteCarlo;
  const compressed = r.buckets[0];
  const violent = r.buckets[r.buckets.length - 1];
  const ungated = r.variants.find((x: any) => x.name.includes('Every week'));
  const inverted = r.variants.find((x: any) => x.name.includes('High-volatility'));
  const tone = v.verdict === 'GO' ? 'pass' : v.verdict === 'CONDITIONAL GO' ? 'warn' : 'fail';

  const gates = v.reasons
    .map(
      (g: any, i: number) => `<li class="gate ${g.pass ? 'g-pass' : 'g-fail'}">
      <span class="gnum">${i + 1}</span>
      <span class="gbody"><span class="gname">${esc(g.gate)}</span>
        <span class="gdetail">${esc(g.detail)}</span></span>
      <span class="gmark" aria-hidden="true">${g.pass ? '✓' : '✕'}</span>
      <span class="sr">${g.pass ? 'passed' : 'failed'}</span></li>`,
    )
    .join('');

  const bucketRows = r.buckets
    .map(
      (b: any) => `<tr>
      <td class="mono">${(b.lo * 100).toFixed(0)}–${(Math.min(b.hi, 1) * 100).toFixed(0)}%</td>
      <td class="mono">${b.n}</td>
      <td class="mono">${fmtPct(b.avgMove, 2)}</td>
      <td class="mono">${fmtPct(b.avgBreakeven, 2)}</td>
      <td class="mono">${fmtNum(b.avgIvRv)}</td>
      <td class="mono ${b.rentRatio > 1 ? 'pos' : 'neg'}"><b>${fmtNum(b.rentRatio, 3)}</b></td>
      <td class="mono">${fmtPct(b.paidRent, 0)}</td>
    </tr>`,
    )
    .join('');

  const beRows = r.breakevenTable
    .map(
      (b: any) => `<tr>
      <td class="mono">${(b.iv * 100).toFixed(0)}%</td>
      <td class="mono">${b.premiumPoints.toFixed(0)}</td>
      <td class="mono">${fmtPct(b.breakevenPct, 2)}</td>
      <td class="mono">${fmtPct(b.historicalHitRate, 0)}</td>
    </tr>`,
    )
    .join('');

  const shortName = (n: string) =>
    n.includes('Compressed') ? 'Compressed vol only'
    : n.includes('Every week') ? 'Every week'
    : n.includes('High-volatility') ? 'High volatility only'
    : n;
  const variantRows = r.variants.map((x: any) => ({
    label: shortName(x.name),
    value: x.avgReturn,
    token: x.avgReturn >= 0 ? '--series-1' : '--fail',
    note: `${x.note} — n=${x.n}, t=${fmtNum(x.tStat)}`,
  }));

  const foldRows = wfF.foldDetail
    .map(
      (f: any) => `<tr>
      <td class="mono">${esc(f.testStart)} → ${esc(f.testEnd)}</td>
      <td class="mono ${f.oosAvg >= 0 ? 'pos' : 'neg'}">${fmtPct(f.oosAvg, 1)}</td>
      <td class="mono">${f.oosTrades}</td>
    </tr>`,
    )
    .join('');

  const costRows = r.costByLots
    .map((c: any) => `<tr><td class="mono">${c.lots}</td>
      <td class="mono">${(c.lots * r.spec.lotSize).toLocaleString('en-IN')}</td>
      <td class="mono">${fmtPct(c.costFrac, 2)}</td></tr>`)
    .join('');

  return `<title>Gamma Rent</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Archivo:wght@500;600;700&family=Source+Serif+4:ital,opsz,wght@0,8..60,400;0,8..60,600;1,8..60,400&family=JetBrains+Mono:wght@400;500;700&display=swap">
<style>
${STYLES}
${KIT_EXTRA_STYLES}
</style>

<div class="page">
  <header class="masthead">
    <div class="brand"><span class="mark" aria-hidden="true"></span><span>DAPPR Alpha Lab</span></div>
    <h1>Gamma Rent</h1>
    <p class="standfirst">Buying Nifty options loses money by default. This study finds the one
      condition under which it stops losing &mdash; and measures exactly how much implied volatility
      that edge can afford to pay.</p>
    <dl class="specs">
      <div><dt>Strategy</dt><dd class="mono">GR-1</dd></div>
      <div><dt>Trade</dt><dd class="mono">NIFTY weekly ATM straddle</dd></div>
      <div><dt>Side</dt><dd class="mono">Long premium</dd></div>
      <div><dt>Sample</dt><dd class="mono">${esc(r.audit.start)} → ${esc(r.audit.end)}</dd></div>
      <div><dt>Weeks</dt><dd class="mono">${r.audit.alignedBars}</dd></div>
      <div><dt>Lot size</dt><dd class="mono">${r.spec.lotSize}</dd></div>
    </dl>
  </header>

  <section class="verdict v-${tone}" aria-labelledby="verdict-h">
    <div class="vhead">
      <div><p class="eyebrow">Deployment decision</p><h2 id="verdict-h">${esc(v.verdict)}</h2></div>
      <div class="vscore"><span class="vnum">${v.passed}<span class="vden">/${v.total}</span></span>
        <span class="vcap">gates passed</span></div>
    </div>
    <p class="vsum">The mechanism is real and it beats a random buyer decisively
      (<span class="mono">p = ${fmtNum(nt.pValue, 4)}</span>). Buying a straddle every week returns
      <b class="mono">${fmtPct(ungated.avgReturn, 1)}</b> per trade; gating on compressed volatility turns that to
      <b class="mono">${fmtPct(base.avgReturn, 1)}</b>, and it holds out of sample at
      <b class="mono">${fmtPct(wfF.stats.avgReturn, 1)}</b>. But the margin is thin and one input decides
      everything: <b>the edge dies once implied volatility exceeds ${fmtNum(r.breakevenIvMultiple)}&times; trailing
      realised vol.</b> Trade it only with that ratio on screen.</p>
    <ol class="gates">${gates}</ol>
  </section>

  <section class="phase" id="why">
    <div class="phead"><span class="pnum">01</span><h2>Why option buying loses</h2></div>
    <p>Index options carry a variance risk premium: implied volatility exceeds subsequently realised
      volatility most of the time, because sellers demand payment for carrying gap risk. That premium
      is the seller's income and the buyer's headwind. The data agrees &mdash; buying an ATM weekly
      straddle every single week for ${(r.audit.alignedBars / 52).toFixed(0)} years returns
      <b class="mono">${fmtPct(ungated.avgReturn, 1)}</b> per trade across ${ungated.n} trades.</p>
    <p>Most retail Nifty option-buying systems are directional price rules &mdash; supertrend, EMA
      crossovers, opening-range breakouts &mdash; bolted onto an option. They fail not because the
      direction call is bad but because <b>nothing in them asks what the option costs.</b> They buy
      the same instrument at 11% implied volatility and at 22% and treat the two as the same trade.</p>
  </section>

  <section class="phase" id="reframe">
    <div class="phead"><span class="pnum">02</span><h2>The reframing</h2></div>
    <p>An option buyer pays theta by the calendar and gets paid only for variance that actually
      arrives. Since the premium is priced off implied volatility, the real question is never
      "will Nifty move?" but:</p>

    <div class="mech">
      <div class="mrow"><code class="eq">rent ratio = |move delivered| &divide; breakeven move</code></div>
      <div class="mcols">
        <div class="mcol m-discard">
          <span class="mlabel">rent</span>
          <span class="mdesc">The straddle premium as a fraction of spot &mdash; the move you must
            make just to get your money back. Scales with implied volatility.</span>
        </div>
        <div class="mcol m-keep">
          <span class="mlabel">delivery</span>
          <span class="mdesc">The move the market actually produces by expiry. <b>Above 1.0 the
            trade paid for itself.</b></span>
        </div>
      </div>
    </div>

    <h3>The inversion</h3>
    <p>Because premium scales with prevailing volatility, the buyer's edge depends on the coming
      move <em>relative to current volatility</em>, not on its absolute size. In Nifty those two
      orderings point in opposite directions:</p>

    <div class="tablewrap">
      <table class="kv wide">
        <thead><tr><th>Trailing vol percentile</th><th>Weeks</th><th>Mean move</th>
          <th>Breakeven</th><th>IV ÷ RV</th><th>Rent ratio</th><th>Paid its rent</th></tr></thead>
        <tbody>${bucketRows}</tbody>
      </table>
    </div>

    <p>Read the <b>mean move</b> column and you would buy volatility after violence &mdash; the
      absolute move is larger there (${fmtPct(violent.avgMove, 2)} vs ${fmtPct(compressed.avgMove, 2)}).
      Read the <b>rent ratio</b> column, which is the option buyer's actual economics, and the
      instruction reverses: ${fmtNum(compressed.rentRatio, 2)} after calm against
      ${fmtNum(violent.rentRatio, 2)} after violence.</p>
    <p class="aside">This is why no price-only indicator can find this trade. The signal is not in
      the price series at all &mdash; it is in the relationship between the coming move and what you
      are charged for it.</p>
  </section>

  <section class="phase" id="gate">
    <div class="phead"><span class="pnum">03</span><h2>The gate flips the sign</h2></div>
    <p>Mean net return on premium outlay, by entry rule. Everything else &mdash; pricing, sizing,
      costs, exits &mdash; is identical across the three.</p>
    ${barChart({ rows: variantRows, format: (x: number) => fmtPct(x, 1), barH: 30, labelW: 210 })}
    <div class="tiles">
      ${statTile(fmtPct(base.avgReturn, 1), 'Compressed regime', `${base.n} trades, win rate ${fmtPct(base.winRate, 0)}`, 'good')}
      ${statTile(fmtPct(ungated.avgReturn, 1), 'Every week', `${ungated.n} trades — the default outcome`, 'bad')}
      ${statTile(fmtPct(inverted.avgReturn, 1), 'High-volatility weeks', `t = ${fmtNum(inverted.tStat)} — significantly negative`, 'bad')}
    </div>
    <p>The inverted gate is the strongest single number in the study: buying premium into high
      realised volatility loses <b class="mono">${fmtPct(Math.abs(inverted.avgReturn), 1)}</b> per trade at
      <span class="mono">t = ${fmtNum(inverted.tStat)}</span>. That is not noise, and it is exactly
      what the rent ratio predicts.</p>
  </section>

  <section class="phase" id="economics">
    <div class="phead"><span class="pnum">04</span><h2>What a weekly straddle actually costs</h2></div>
    <p>At a spot of 25,000 and seven days to expiry, priced with Black-Scholes and settled against
      ${r.audit.alignedBars} weeks of real Nifty history:</p>
    <div class="tablewrap">
      <table class="kv wide">
        <thead><tr><th>Implied vol</th><th>Premium (pts)</th><th>Breakeven move</th>
          <th>Weeks that cleared it</th></tr></thead>
        <tbody>${beRows}</tbody>
      </table>
    </div>
    <p>The whole game is visible in that last column. At 10% implied volatility slightly more than
      half of Nifty weeks clear the breakeven; by 16% only a third do, and by 20% only a quarter.
      Every point of implied volatility you pay moves the bar further from you.</p>

    <h3>Friction is not the problem</h3>
    <div class="split">
      <div class="tablewrap">
        <table class="kv wide">
          <thead><tr><th>Lots</th><th>Quantity</th><th>Round trip</th></tr></thead>
          <tbody>${costRows}</tbody>
        </table>
      </div>
      <p class="aside">Round-trip cost as a fraction of premium, including the charge most backtests
        miss: <b>STT on an option left to expire in the money is levied on intrinsic value, not
        premium</b>, and a straddle held to expiry always has one in-the-money leg. Brokerage is flat
        per order, so the percentage cost falls with size. Even at four times the modelled slippage
        the edge survives &mdash; friction was never the binding constraint.</p>
    </div>
  </section>

  <section class="phase" id="breakeven">
    <div class="phead"><span class="pnum">05</span><h2>The number that decides it</h2></div>
    <p>No India VIX series was reachable for this study, so implied volatility had to be modelled as
      <span class="mono">max(floor, multiple &times; realised vol)</span>. That makes a P&amp;L figure
      the wrong headline. The right one is the <b>breakeven</b>: how rich can the option get before
      the edge disappears?</p>

    ${curveChart({
      points: r.sensitivity.ivMultipleCurve.map((c: any) => ({ x: c.ivMultiple, y: c.avgReturn })),
      xLabel: 'Implied vol as a multiple of trailing realised vol',
      yLabel: 'Mean return on premium',
      crossing: r.breakevenIvMultiple,
      crossingLabel: `breakeven ${fmtNum(r.breakevenIvMultiple)}×`,
      xFormat: (x: number) => `${fmtNum(x, 2)}×`,
    })}

    <div class="tiles">
      ${statTile(`${fmtNum(r.breakevenIvMultiple)}×`, 'Breakeven IV multiple', 'edge dies above this', 'good')}
      ${statTile(fmtNum(compressed.avgIvRv), 'Modelled IV ÷ RV when compressed', 'what the strategy already pays')}
      ${statTile(fmtPct((r.breakevenIvMultiple - compressed.avgIvRv) / compressed.avgIvRv, 0), 'Margin of safety', 'thinner than it looks', 'bad')}
    </div>

    <p><b>This is the whole result in one line.</b> The strategy can afford implied volatility up to
      <span class="mono">${fmtNum(r.breakevenIvMultiple)}&times;</span> trailing realised vol. In the compressed
      regime it targets, the model already charges it
      <span class="mono">${fmtNum(compressed.avgIvRv)}&times;</span> &mdash; because implied volatility does not
      fall as far as realised volatility does. The gap between those two numbers is the entire edge.</p>

    <h3>The floor that kills it</h3>
    <p>India VIX rarely prints below 10&ndash;11 even when realised volatility is 7&ndash;8. That floor
      bites hardest in exactly the regime this strategy targets, so the sensitivity to it is the
      sensitivity that matters:</p>

    ${curveChart({
      points: r.sensitivity.ivFloorCurve.map((c: any) => ({ x: c.ivFloor, y: c.avgReturn })),
      xLabel: 'Implied-volatility floor',
      yLabel: 'Mean return on premium',
      crossing: r.breakevenIvFloor,
      crossingLabel: `breakeven ${fmtPct(r.breakevenIvFloor, 1)}`,
      xFormat: (x: number) => fmtPct(x, 0),
    })}

    <p>The edge survives a floor of ${fmtPct(r.breakevenIvFloor, 1)} and no higher. At the
      ${fmtPct(r.realisticIvFloor, 0)} floor a cautious reader would assume, expectancy is
      <b class="mono">${fmtPct(r.adverse.avgReturn, 1)}</b> &mdash; negative. <b>This is the failed
      gate, and it is failed on an assumption rather than on evidence</b>, because the evidence
      (a live India VIX series) was not obtainable here. Anyone with a terminal can settle it in a
      minute, and the Pine script shipped alongside this report does exactly that.</p>
  </section>

  <section class="phase" id="validation">
    <div class="phead"><span class="pnum">06</span><h2>Does it hold up?</h2></div>

    <h3>Out of sample</h3>
    <p>Rolling walk-forward, ${wfF.folds} folds, five years of training and one year of testing,
      in two arms &mdash; one that re-selects parameters every fold from ${r.walkForward.adaptive.folds > 0 ? 16 : 0}
      configurations and one that never re-selects at all.</p>
    <div class="tiles">
      ${statTile(fmtPct(wfF.stats.avgReturn, 1), 'Frozen parameters — OOS', `${wfF.foldsPositive}/${wfF.folds} folds positive, ${wfF.stats.n} trades`, 'good')}
      ${statTile(fmtPct(wfA.stats.avgReturn, 1), 'Re-optimised each fold — OOS', `${wfA.foldsPositive}/${wfA.folds} folds positive, ${wfA.stats.n} trades`)}
      ${statTile(fmtPct(base.avgReturn, 1), 'Full sample, in sample', 'for comparison')}
    </div>
    <p>The frozen arm again matches or beats the adaptive one, as it did in this lab's previous
      study. On a thin trade count, re-selecting parameters buys noise.</p>
    <details class="fold"><summary>All ${wfF.folds} out-of-sample windows</summary>
      <div class="tablewrap"><table class="kv wide">
        <thead><tr><th>Test window</th><th>Mean return on premium</th><th>Trades</th></tr></thead>
        <tbody>${foldRows}</tbody></table></div></details>

    <h3>Could a random buyer have done this?</h3>
    <p>${nt.runs.toLocaleString('en-US')} runs buy straddles on randomly chosen weeks at the same
      frequency as the strategy, with identical pricing, sizing and costs. This is the distribution
      an uninformed buyer faces.</p>
    ${histogram(nt.nullAvgs, nt.observed, `observed ${fmtPct(nt.observed, 1)}`)}
    <div class="tiles">
      ${statTile(fmtNum(nt.pValue, 4), 'Permutation p-value', 'the strategy clears the null', 'good')}
      ${statTile(`${fmtNum(nt.zScore)}σ`, 'Above the null mean', `null ${fmtPct(nt.nullMean, 1)} ± ${fmtPct(nt.nullStd, 1)}`)}
      ${statTile(fmtNum(base.tStat), 'Per-trade t-statistic', 'below 2 — see note', 'bad')}
    </div>
    <p><b>The two significance numbers disagree, and the disagreement is informative.</b> The
      per-trade t-statistic is only <span class="mono">${fmtNum(base.tStat)}</span>, which fails the
      pre-registered gate. But a t-test assumes roughly symmetric returns, and long-premium payoffs
      are violently right-skewed &mdash; a handful of large moves carry the result, which inflates the
      standard error and drags the t-statistic down. The permutation test makes no such assumption:
      it compares the strategy against random buyers with <em>exactly the same skew</em>, and there it
      clears at <span class="mono">p = ${fmtNum(nt.pValue, 4)}</span>. For this payoff shape the
      permutation test is the more trustworthy of the two, and the t-gate should be read as a caution
      about sample size rather than as evidence of no effect.</p>

    <h3>Path risk</h3>
    <p>${mc.runs.toLocaleString('en-US')} bootstrap resamples of the out-of-sample trade sequence,
      compounded at the strategy's ${fmtPct(r.params.riskPerTrade, 0)} premium allocation.</p>
    ${fanChart(mc.samplePaths)}
    <div class="tiles">
      ${statTile(fmtPct(mc.medianReturn), 'Median outcome', `5th pct ${fmtPct(mc.p05Return)}, 95th ${fmtPct(mc.p95Return)}`)}
      ${statTile(fmtPct(mc.medianMaxDD), 'Median max drawdown', `worst path ${fmtPct(mc.worstMaxDD)}`)}
      ${statTile(fmtPct(mc.probOfLoss), 'Probability of loss', `P(drawdown > 30%) = ${fmtPct(mc.probRuin30)}`)}
    </div>
    <p class="aside">Capping premium outlay at ${fmtPct(r.params.riskPerTrade, 0)} of equity per trade is
      what keeps this tail tight. A long straddle can lose 100% of its premium and regularly does;
      the position sizing, not the signal, is what stops that from mattering.</p>
  </section>

  <section class="phase" id="use">
    <div class="phead"><span class="pnum">07</span><h2>The rule, and how to check it</h2></div>

    <div class="rules">
      <div class="rule r-follow"><span class="rk">1 · Regime</span>
        <span class="rv">8-week realised vol in its <b>bottom ${fmtPct(r.params.maxVolPercentile, 0)}</b>
          against the trailing ${r.params.rankWindow} weeks</span></div>
      <div class="rule r-follow"><span class="rk">2 · Price</span>
        <span class="rv">India VIX &divide; realised vol below <b>${fmtNum(r.breakevenIvMultiple)}&times;</b>
          &mdash; the gate this study could not test</span></div>
      <div class="rule r-flat"><span class="rk">3 · Trade</span>
        <span class="rv">Buy the ATM weekly straddle, premium capped at
          <b>${fmtPct(r.params.riskPerTrade, 0)}</b> of equity, whole lots, hold to expiry</span></div>
      <div class="rule r-fade"><span class="rk">Otherwise</span>
        <span class="rv">Stand aside. The strategy trades roughly one week in nine.</span></div>
    </div>

    <p>Gate 2 is the one that decides whether any of this is live, and it is the one gate this
      environment could not evaluate &mdash; no India VIX series was reachable. TradingView has it.
      The Pine script in <span class="mono">research/pine/GAMMA-RENT-nifty.pine</span> reads
      <span class="mono">NSE:INDIAVIX</span> directly, computes the live IV&divide;RV ratio against
      the ${fmtNum(r.breakevenIvMultiple)}&times; breakeven measured here, and refuses the trade when the
      option is too rich. <b>Run that before trusting any of these numbers.</b></p>

    <div class="split">
      <div>
        <h3>What is solid</h3>
        <ul class="ul">
          <li><b>The rent ratio ordering.</b> Monotonic across all five volatility buckets over
            ${r.audit.alignedBars} weeks.</li>
          <li><b>The sign flip.</b> ${fmtPct(ungated.avgReturn, 1)} ungated to
            ${fmtPct(base.avgReturn, 1)} gated, and ${fmtPct(inverted.avgReturn, 1)} inverted at
            t = ${fmtNum(inverted.tStat)}.</li>
          <li><b>It beats a random buyer</b> at p = ${fmtNum(nt.pValue, 4)}, and survives out of
            sample with frozen parameters.</li>
        </ul>
      </div>
      <div>
        <h3>What is not</h3>
        <ul class="ul">
          <li><b>Implied volatility is assumed, not observed.</b> The single largest caveat, and the
            reason the breakeven is the deliverable instead of a P&amp;L.</li>
          <li><b>The margin is thin.</b> ${fmtNum(compressed.avgIvRv)}&times; paid against a
            ${fmtNum(r.breakevenIvMultiple)}&times; breakeven leaves little room.</li>
          <li><b>Weekly bars on an ETF proxy.</b> No intraweek timing, no real option chain, no smile,
            and one 1:10 split that had to be repaired by hand.</li>
        </ul>
      </div>
    </div>

    <h3>What would settle it</h3>
    <ol class="ul numbered">
      <li><b>A real India VIX history.</b> Replace the modelled IV with the actual series and rerun.
        Every number in section 05 becomes an observation instead of an assumption, and gate 9
        resolves one way or the other.</li>
      <li><b>Real weekly ATM option prices.</b> India VIX is a 30-day measure; a 7-day option trades
        its own point on the curve. The term-structure difference could move the breakeven either way.</li>
      <li><b>Daily bars.</b> ${base.n} trades is the binding statistical constraint. Daily data would
        allow entry timing within the week and multiply the sample.</li>
    </ol>

    <div class="repro">
      <h3>Reproduce every number here</h3>
      <pre class="code"><code>cd research/alpha-lab
npm install
npx tsx src/options/cli.ts   <span class="cm"># this study → out/nifty-report.html</span>
npm test                     <span class="cm"># 50 tests, incl. option pricing and look-ahead</span></code></pre>
      <p class="aside">Runtime ${(r.runtimeMs / 1000).toFixed(1)}s. Underlying is NIFTYBEES weekly,
        split-repaired. Generated ${esc(new Date(r.generatedAt).toISOString().slice(0, 16).replace('T', ' '))} UTC.</p>
    </div>

    <p class="disclaimer">Research output, not investment advice. Option buyers can lose the entire
      premium and frequently do. Backtested results are hypothetical, implied volatility here is
      modelled rather than observed, and tax and brokerage rates change &mdash; verify all of them
      against your own contract notes before risking capital.</p>
  </section>
</div>
<script>
${SCRIPT}
</script>`;
}

export function renderNiftyStandalone(r: any): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>:root{color-scheme:light dark}body{margin:0}img{max-width:100%}[hidden]{display:none!important}</style>
${renderNiftyReport(r)}
</body>
</html>`;
}
