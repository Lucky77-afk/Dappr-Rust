/**
 * DAPPR Alpha Lab -- research runner.
 *
 * Executes the full pipeline (phases 1-5) and writes `out/results.json` plus a
 * self-contained `out/report.html`. Every number in the report comes from this
 * one run, so the report can always be regenerated from source.
 *
 *   npx tsx src/cli.ts [--quick] [--asset FILE] [--factor FILE] [--out DIR]
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { auditData, loadAligned } from './data.js';
import { DEFAULT_PARAMS, computeFeatures, betaInstabilityPercentile, evaluateSignal } from './features.js';
import { DEFAULT_COSTS, runBacktest } from './backtest.js';
import { buyHoldMetrics, computeMetrics, deflatedSharpe, probabilisticSharpe } from './metrics.js';
import { ablationStudy, costSensitivity, heatmap, sweep, type GridAxis } from './optimize.js';
import { walkForward } from './walkforward.js';
import { blockBootstrap, shuffledSignalNull, tradeOrderMonteCarlo } from './montecarlo.js';
import { buildGrid } from './optimize.js';
import { crossAssetTest } from './crossasset.js';
import { mean, quantile, stdev } from './stats.js';
import { renderReport, renderStandalone } from './report.js';
import type { StrategyParams } from './types.js';

const HERE = dirname(fileURLToPath(import.meta.url));

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const QUICK = process.argv.includes('--quick');
const OUT_DIR = arg('out', join(HERE, '..', 'out'))!;

function log(msg: string) {
  process.stdout.write(`${msg}\n`);
}

/**
 * The configuration carried into validation.
 *
 * It differs from DEFAULT_PARAMS in exactly one way: `enableReversion` is off.
 * That is not a tuning choice -- it is hypothesis H2 being rejected by its own
 * in-sample t-test (see `modeStats` below). Every numeric parameter is left at
 * its a-priori value. Deliberately keeping the numbers untouched is what makes
 * the fixed-parameter walk-forward below an honest test.
 */
const HEADLINE_PARAMS: StrategyParams = { ...DEFAULT_PARAMS, enableReversion: false };

/** Walk-forward protocol, fixed before any result was inspected. */
const WF_PROTOCOL = { trainBars: 365, testBars: 90, warmupBars: 220 };

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const t0 = Date.now();

  // ---------------------------------------------------------------- phase 2
  log('[1/8] Loading and auditing data...');
  const series = loadAligned({
    assetFile: arg('asset'),
    factorFile: arg('factor'),
    start: arg('start'),
    end: arg('end'),
  });
  const audit = auditData(series);
  log(`      ${audit.alignedBars} aligned bars, ${audit.start} -> ${audit.end}`);

  const features = computeFeatures(series, DEFAULT_PARAMS);
  const finiteR2 = features.rSquared.filter(Number.isFinite);
  const finiteBeta = features.beta.filter(Number.isFinite);
  const factorStats = {
    meanBeta: mean(finiteBeta),
    stdBeta: stdev(finiteBeta),
    minBeta: Math.min(...finiteBeta),
    maxBeta: Math.max(...finiteBeta),
    meanR2: mean(finiteR2),
    medianR2: quantile(finiteR2, 0.5),
    p90R2: quantile(finiteR2, 0.9),
  };
  log(`      BTC explains ${(factorStats.meanR2 * 100).toFixed(1)}% of SOL variance (mean R2), beta ${factorStats.meanBeta.toFixed(2)}`);

  // Signal diagnostics: where do the bars go?
  const betaInstPct = betaInstabilityPercentile(features);
  const blockCounts: Record<string, number> = {};
  let longBars = 0, shortBars = 0;
  for (let i = 0; i < features.dates.length; i++) {
    const s = evaluateSignal(features, i, DEFAULT_PARAMS, betaInstPct);
    if (s.direction === 0) blockCounts[s.block ?? 'flat'] = (blockCounts[s.block ?? 'flat'] ?? 0) + 1;
    else if (s.direction === 1) longBars++;
    else shortBars++;
  }

  // ---------------------------------------------------------------- phase 3
  log('[2/8] In-sample reference backtest...');
  const isRun = runBacktest(features, DEFAULT_PARAMS, { costs: DEFAULT_COSTS });
  const isMetrics = computeMetrics(isRun);
  const bh = buyHoldMetrics(features.close, features.dates);
  log(`      IS Sharpe ${isMetrics.sharpe.toFixed(2)} | ${isMetrics.trades} trades | maxDD ${(isMetrics.maxDrawdown * 100).toFixed(1)}%`);
  log(`      Buy & hold Sharpe ${bh.sharpe.toFixed(2)} | maxDD ${(bh.maxDrawdown * 100).toFixed(1)}%`);

  // Per-mode attribution -- this is the hypothesis test that matters.
  const modeStats = ['continuation', 'reversion'].map((mode) => {
    const ts = isRun.trades.filter((t) => t.mode === mode);
    const rs = ts.map((t) => t.returnPct);
    return {
      mode,
      trades: ts.length,
      avgReturn: ts.length ? mean(rs) : 0,
      winRate: ts.length ? ts.filter((t) => t.pnl > 0).length / ts.length : 0,
      totalPnl: ts.reduce((a, t) => a + t.pnl, 0),
      tStat: ts.length > 2 ? (mean(rs) / (stdev(rs) / Math.sqrt(rs.length))) : 0,
    };
  });
  for (const m of modeStats) {
    log(`      ${m.mode.padEnd(13)} n=${String(m.trades).padStart(3)} avg=${(m.avgReturn * 100).toFixed(3)}% t=${m.tStat.toFixed(2)}`);
  }

  // ---------------------------------------------------------------- phase 4a
  log('[3/8] Ablation study...');
  const ablations = ablationStudy(series, DEFAULT_PARAMS);
  for (const a of ablations) {
    log(`      ${a.name.padEnd(24)} Sharpe ${a.sharpe.toFixed(2)} (${a.deltaSharpe >= 0 ? '+' : ''}${a.deltaSharpe.toFixed(2)})  n=${a.trades}`);
  }

  log('[4/8] Cost sensitivity...');
  const costs = costSensitivity(series, HEADLINE_PARAMS);

  // ---------------------------------------------------------------- phase 4b
  log('[5/8] Parameter sweep...');
  const axes: GridAxis[] = QUICK
    ? [
        { key: 'betaWindow', values: [45, 60, 90] },
        { key: 'residHorizon', values: [3, 5, 8] },
        { key: 'rssEntry', values: [0.75, 1.0, 1.25] },
      ]
    : [
        { key: 'betaWindow', values: [30, 45, 60, 90] },
        { key: 'residHorizon', values: [3, 5, 8, 13] },
        { key: 'rssEntry', values: [0.75, 1.0, 1.25, 1.5] },
        { key: 'parHigh', values: [0.25, 0.5, 0.75] },
      ];
  const sw = sweep(series, HEADLINE_PARAMS, axes);
  log(`      ${sw.points.length} configs | ${(sw.positiveFraction * 100).toFixed(0)}% positive Sharpe | mean ${sw.sharpeMean.toFixed(2)} +/- ${sw.sharpeStd.toFixed(2)}`);
  log(`      peak ${sw.best.metrics.sharpe.toFixed(2)} | robust-neighbourhood pick ${sw.bestRobust.metrics.sharpe.toFixed(2)} (nbhd ${sw.robustScore.toFixed(2)})`);

  const heat1 = heatmap(sw, 'betaWindow', 'residHorizon');
  const heat2 = heatmap(sw, 'rssEntry', QUICK ? 'betaWindow' : 'parHigh');

  // ---------------------------------------------------------------- phase 3b
  log('[6/8] Walk-forward validation (two arms)...');

  // ARM A -- adaptive: re-select parameters from the grid on every fold.
  // This is what "walk-forward optimisation" usually means.
  const wfGrid: StrategyParams[] = buildGrid(HEADLINE_PARAMS, axes);
  const wfAdaptive = walkForward(series, wfGrid, WF_PROTOCOL);
  log(`      A/adaptive (${wfGrid.length}-config re-selection per fold):`);
  log(`        ${wfAdaptive.folds.length} folds | OOS Sharpe ${wfAdaptive.metrics.sharpe.toFixed(2)} | IS mean ${wfAdaptive.meanIsSharpe.toFixed(2)} | efficiency ${(wfAdaptive.efficiency * 100).toFixed(0)}%`);
  log(`        ${wfAdaptive.foldsPositive}/${wfAdaptive.folds.length} folds profitable | trades ${wfAdaptive.metrics.trades}`);

  // ARM B -- frozen: one config, never re-fitted. The training windows only
  // advance the clock, so every test bar is genuinely out of sample.
  const wfFixed = walkForward(series, [HEADLINE_PARAMS], WF_PROTOCOL);
  log(`      B/frozen (single a-priori config, zero selection freedom):`);
  log(`        ${wfFixed.folds.length} folds | OOS Sharpe ${wfFixed.metrics.sharpe.toFixed(2)} | ${wfFixed.foldsPositive}/${wfFixed.folds.length} folds profitable`);
  log(`        OOS trades ${wfFixed.metrics.trades} | OOS return ${(wfFixed.metrics.totalReturn * 100).toFixed(1)}% | maxDD ${(wfFixed.metrics.maxDrawdown * 100).toFixed(1)}%`);
  log(`      => selection cost: ${(wfFixed.metrics.sharpe - wfAdaptive.metrics.sharpe).toFixed(2)} Sharpe lost to per-fold re-optimisation`);

  // The frozen arm is the one the verdict is graded on.
  const wf = wfFixed;

  // ---------------------------------------------------------------- phase 4c
  log('[7/8] Monte Carlo and null-model tests...');
  const mcRuns = QUICK ? 1000 : 5000;
  const nullRuns = QUICK ? 150 : 400;

  const stitched = {
    dates: wf.oosDates,
    equity: wf.oosEquity,
    returns: wf.oosReturns,
    exposure: wf.oosReturns.map(() => 0),
    trades: wf.oosTrades,
    initialEquity: 10_000,
    finalEquity: wf.oosEquity[wf.oosEquity.length - 1] ?? 10_000,
    totalCosts: wf.oosTrades.reduce((a, t) => a + t.costs, 0),
    timeInMarket: wf.metrics.timeInMarket,
  };

  const mcTrades = tradeOrderMonteCarlo(stitched, mcRuns, 42);
  const mcBlocks = blockBootstrap(wf.oosReturns, QUICK ? 500 : 2000, 20, 7);
  // The null must be built from the SAME configuration the verdict grades, and
  // must trade at the same frequency -- otherwise we would be comparing our
  // strategy against a random trader with a different risk profile.
  const headlineFeatures = computeFeatures(series, HEADLINE_PARAMS);
  const headlineRun = runBacktest(headlineFeatures, HEADLINE_PARAMS, { costs: DEFAULT_COSTS });
  const headlineMetrics = computeMetrics(headlineRun);
  const tradeRate = headlineFeatures.dates.length > 0
    ? headlineRun.trades.length / headlineFeatures.dates.length
    : 0.05;
  const nullTest = shuffledSignalNull(
    headlineFeatures, HEADLINE_PARAMS, wf.metrics.sharpe, tradeRate, nullRuns, DEFAULT_COSTS, 1234,
  );
  log(`      Null Sharpe ${nullTest.nullMean.toFixed(2)} +/- ${nullTest.nullStd.toFixed(2)} | OOS ${wf.metrics.sharpe.toFixed(2)} | p=${nullTest.pValue.toFixed(4)} | z=${nullTest.zScore.toFixed(2)}`);

  log('[8/8] Cross-asset validation (frozen config, no refitting)...');
  const crossAsset = crossAssetTest(['SOLUSD', 'ETHUSD', 'AVAXUSD'], HEADLINE_PARAMS);
  for (const a of crossAsset) {
    if (a.error) { log(`      ${a.symbol.padEnd(8)} SKIPPED: ${a.error}`); continue; }
    log(`      ${a.symbol.padEnd(8)} R2 ${(a.meanR2 * 100).toFixed(0)}% beta ${a.meanBeta.toFixed(2)} | IS Sharpe ${a.isSharpe.toFixed(2)} | OOS ${a.oosSharpe.toFixed(2)} (${a.oosFoldsPositive}/${a.oosFolds}) | B&H ${a.buyHoldSharpe.toFixed(2)}`);
  }

  const psr = probabilisticSharpe(wf.oosReturns, wf.metrics.sharpe, 0);
  const dsr = deflatedSharpe(wf.oosReturns, wf.metrics.sharpe, sw.points.map((p) => p.metrics.sharpe));
  log(`      PSR ${(psr * 100).toFixed(1)}% | DSR ${(dsr.dsr * 100).toFixed(1)}% over ${dsr.trials} trials`);

  // ---------------------------------------------------------------- verdict
  const verdict = decideVerdict({
    oosSharpe: wf.metrics.sharpe,
    efficiency: wf.efficiency,
    foldsPositive: wf.foldsPositive,
    folds: wf.folds.length,
    pValue: nullTest.pValue,
    dsr: dsr.dsr,
    positiveFraction: sw.positiveFraction,
    probRuin25: mcTrades.probRuin25,
    costSurvives: (costs.find((c) => c.multiplier === 2)?.sharpe ?? -1) > 0,
    crossAssetPositive: crossAsset.filter((a) => !a.error && a.oosSharpe > 0).length,
    crossAssetTotal: crossAsset.filter((a) => !a.error).length,
  });
  log(`\n=== VERDICT: ${verdict.verdict} ===`);
  for (const r of verdict.reasons) log(`  ${r.pass ? 'PASS' : 'FAIL'}  ${r.gate}: ${r.detail}`);

  const results = {
    generatedAt: new Date().toISOString(),
    runtimeMs: Date.now() - t0,
    quick: QUICK,
    audit,
    factorStats,
    params: DEFAULT_PARAMS,
    costModel: DEFAULT_COSTS,
    signalDiagnostics: { blockCounts, longBars, shortBars, totalBars: features.dates.length },
    inSample: { metrics: isMetrics, buyHold: bh, modeStats, headline: headlineMetrics },
    equityCurve: {
      dates: headlineRun.dates.filter((_, i) => i % 3 === 0),
      strategy: headlineRun.equity.filter((_, i) => i % 3 === 0),
      buyHold: features.close
        .slice(features.close.length - headlineRun.equity.length)
        .map((c, _i, a) => (c / a[0]) * 10_000)
        .filter((_, i) => i % 3 === 0),
    },
    ablations,
    costs,
    sweep: {
      configs: sw.points.length,
      positiveFraction: sw.positiveFraction,
      sharpeMean: sw.sharpeMean,
      sharpeStd: sw.sharpeStd,
      best: { params: sw.best.params, sharpe: sw.best.metrics.sharpe, cagr: sw.best.metrics.cagr },
      bestRobust: {
        params: sw.bestRobust.params,
        sharpe: sw.bestRobust.metrics.sharpe,
        neighbourhood: sw.robustScore,
      },
      sharpes: sw.points.map((p) => p.metrics.sharpe),
      heatmaps: [
        { xKey: 'betaWindow', yKey: 'residHorizon', ...heat1 },
        { xKey: 'rssEntry', yKey: QUICK ? 'betaWindow' : 'parHigh', ...heat2 },
      ],
    },
    walkForwardAdaptive: {
      configs: wfGrid.length,
      metrics: wfAdaptive.metrics,
      meanIsSharpe: wfAdaptive.meanIsSharpe,
      efficiency: wfAdaptive.efficiency,
      foldsPositive: wfAdaptive.foldsPositive,
      folds: wfAdaptive.folds.length,
      dates: wfAdaptive.oosDates.filter((_, i) => i % 2 === 0),
      equity: wfAdaptive.oosEquity.filter((_, i) => i % 2 === 0),
      foldDetail: wfAdaptive.folds.map((f) => ({
        index: f.index, testStart: f.testStart, testEnd: f.testEnd,
        isSharpe: f.isSharpe, oosSharpe: f.oosSharpe, oosReturn: f.oosReturn,
        chosen: {
          betaWindow: f.chosen.betaWindow, residHorizon: f.chosen.residHorizon,
          rssEntry: f.chosen.rssEntry, parHigh: f.chosen.parHigh,
        },
      })),
    },
    crossAsset,
    headlineParams: HEADLINE_PARAMS,
    wfProtocol: WF_PROTOCOL,
    walkForward: {
      folds: wf.folds.map((f) => ({
        index: f.index,
        trainStart: f.trainStart, trainEnd: f.trainEnd,
        testStart: f.testStart, testEnd: f.testEnd,
        isSharpe: f.isSharpe, oosSharpe: f.oosSharpe,
        oosReturn: f.oosReturn, oosTrades: f.oosTrades, oosMaxDD: f.oosMaxDD,
        chosen: {
          betaWindow: f.chosen.betaWindow,
          residHorizon: f.chosen.residHorizon,
          rssEntry: f.chosen.rssEntry,
          parHigh: f.chosen.parHigh,
        },
      })),
      metrics: wf.metrics,
      meanIsSharpe: wf.meanIsSharpe,
      efficiency: wf.efficiency,
      foldsPositive: wf.foldsPositive,
      dates: wf.oosDates.filter((_, i) => i % 2 === 0),
      equity: wf.oosEquity.filter((_, i) => i % 2 === 0),
    },
    monteCarlo: {
      // Only the trade-order fan is drawn, and only a sample of it. The block
      // bootstrap keeps its summary statistics but drops its (very long) paths
      // so results.json stays small enough to commit and diff.
      tradeOrder: { ...mcTrades, samplePaths: mcTrades.samplePaths.slice(0, 120).map(round6) },
      blockBootstrap: { ...mcBlocks, samplePaths: [] },
    },
    nullTest: { ...nullTest, nullSharpes: nullTest.nullSharpes.slice(0, 400) },
    significance: { psr, ...dsr },
    verdict,
  };

  const jsonPath = join(OUT_DIR, 'results.json');
  writeFileSync(jsonPath, JSON.stringify(results, null, 2));
  log(`\nWrote ${jsonPath}`);

  const htmlPath = join(OUT_DIR, 'report.html');
  writeFileSync(htmlPath, renderStandalone(results));
  log(`Wrote ${htmlPath}`);

  // Fragment form (no <html>/<head>/<body>) for publishing as an Artifact.
  const fragPath = join(OUT_DIR, 'report.artifact.html');
  writeFileSync(fragPath, renderReport(results));
  log(`Wrote ${fragPath}`);
  log(`Done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

/** Trim float noise so the JSON record stays compact and diffable. */
function round6(path: number[]): number[] {
  return path.map((v) => (Number.isFinite(v) ? +v.toFixed(6) : v));
}

export interface Gate {
  gate: string;
  pass: boolean;
  detail: string;
}

/**
 * The Go/No-Go rule, fixed BEFORE the results were seen. Every gate is a
 * necessary condition; a single failure downgrades the verdict. This is
 * deliberately hard to pass -- the default answer to "should we deploy?" is no.
 */
export function decideVerdict(x: {
  oosSharpe: number;
  efficiency: number;
  foldsPositive: number;
  folds: number;
  pValue: number;
  dsr: number;
  positiveFraction: number;
  probRuin25: number;
  costSurvives: boolean;
  crossAssetPositive: number;
  crossAssetTotal: number;
}): { verdict: 'GO' | 'CONDITIONAL GO' | 'NO-GO'; reasons: Gate[]; passed: number; total: number } {
  const reasons: Gate[] = [
    {
      gate: 'OOS Sharpe > 0.75',
      pass: x.oosSharpe > 0.75,
      detail: `walk-forward out-of-sample Sharpe = ${x.oosSharpe.toFixed(2)}`,
    },
    {
      gate: 'IS->OOS efficiency > 50%',
      pass: x.efficiency > 0.5,
      detail: `OOS/IS Sharpe ratio = ${(x.efficiency * 100).toFixed(0)}%`,
    },
    {
      gate: 'Majority of folds profitable',
      pass: x.folds > 0 && x.foldsPositive / x.folds >= 0.6,
      detail: `${x.foldsPositive}/${x.folds} folds positive`,
    },
    {
      gate: 'Beats random-signal null at p < 0.05',
      pass: x.pValue < 0.05,
      detail: `permutation p-value = ${x.pValue.toFixed(4)}`,
    },
    {
      gate: 'Deflated Sharpe > 0.90',
      pass: Number.isFinite(x.dsr) && x.dsr > 0.9,
      detail: `DSR = ${(x.dsr * 100).toFixed(1)}%`,
    },
    {
      gate: 'Parameter plateau > 60% positive',
      pass: x.positiveFraction > 0.6,
      detail: `${(x.positiveFraction * 100).toFixed(0)}% of the grid has positive Sharpe`,
    },
    {
      gate: 'P(drawdown > 25%) < 10%',
      pass: x.probRuin25 < 0.1,
      detail: `Monte Carlo ruin probability = ${(x.probRuin25 * 100).toFixed(1)}%`,
    },
    {
      // The thesis is about high-beta alts in general, not about SOL. If the
      // frozen config only works on the asset it was built on, the result is a
      // property of that asset's history, not of the mechanism.
      gate: 'Generalises across assets',
      pass:
        x.crossAssetTotal > 1 &&
        x.crossAssetPositive / x.crossAssetTotal >= 0.66,
      detail: `${x.crossAssetPositive}/${x.crossAssetTotal} assets show positive OOS Sharpe on the frozen config`,
    },
    {
      gate: 'Survives 2x cost shock',
      pass: x.costSurvives,
      detail: x.costSurvives ? 'Sharpe stays positive at 2x fees+slippage' : 'edge dies at 2x costs',
    },
  ];
  const passed = reasons.filter((r) => r.pass).length;
  const verdict = passed === reasons.length ? 'GO' : passed >= 6 ? 'CONDITIONAL GO' : 'NO-GO';
  return { verdict, reasons, passed, total: reasons.length };
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
