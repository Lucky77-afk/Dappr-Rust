/**
 * Phase 3 -- walk-forward validation.
 *
 * The only number in this project that means anything is the stitched
 * out-of-sample curve produced here. Everything else is in-sample and
 * therefore contaminated by the fact that we chose the parameters.
 *
 * Protocol (rolling, non-anchored):
 *   train on [t, t+trainBars)  ->  pick the best params by `objective`
 *   trade  on [t+trainBars, t+trainBars+testBars)  ->  record, never re-pick
 *   step forward by testBars and repeat
 *
 * The test windows are disjoint and contiguous, so concatenating their returns
 * gives one continuous OOS track record. Parameters are re-selected on every
 * fold, which means the reported OOS result includes the cost of the selection
 * process itself -- the part most backtests quietly omit.
 */

import { runBacktest, DEFAULT_COSTS } from './backtest.js';
import { computeFeatures } from './features.js';
import { computeMetrics, maxDrawdown } from './metrics.js';
import type { AlignedSeries, BacktestResult, CostModel, FeatureSet, Metrics, StrategyParams, Trade } from './types.js';

export interface WalkForwardOptions {
  trainBars: number;
  testBars: number;
  /** Bars of feature warm-up that must precede the first training bar. */
  warmupBars: number;
  costs?: CostModel;
  /** Ranking function applied to in-sample results when choosing params. */
  objective?: (m: Metrics) => number;
}

export interface Fold {
  index: number;
  trainStart: string;
  trainEnd: string;
  testStart: string;
  testEnd: string;
  chosen: StrategyParams;
  isSharpe: number;
  oosSharpe: number;
  oosReturn: number;
  oosTrades: number;
  oosMaxDD: number;
}

export interface WalkForwardResult {
  folds: Fold[];
  /** Concatenated OOS returns across every fold, in chronological order. */
  oosDates: string[];
  oosReturns: number[];
  oosEquity: number[];
  oosTrades: Trade[];
  metrics: Metrics;
  /** Mean in-sample Sharpe across folds, for the degradation ratio. */
  meanIsSharpe: number;
  /** OOS Sharpe / IS Sharpe. Below ~0.5 signals curve fitting. */
  efficiency: number;
  foldsPositive: number;
}

/**
 * Default objective. Deliberately not raw Sharpe: it penalises configurations
 * that reach a good ratio on a handful of trades, and it caps the reward for
 * deep drawdowns. Selecting on raw Sharpe is how you pick the lucky corner.
 */
export function defaultObjective(m: Metrics): number {
  if (m.trades < 5) return -Infinity;
  const ddPenalty = 1 + Math.abs(m.maxDrawdown) * 2;
  const sampleWeight = Math.min(1, m.trades / 20);
  return (m.sharpe / ddPenalty) * sampleWeight;
}

export function walkForward(
  series: AlignedSeries,
  grid: StrategyParams[],
  opts: WalkForwardOptions,
): WalkForwardResult {
  const costs = opts.costs ?? DEFAULT_COSTS;
  const objective = opts.objective ?? defaultObjective;
  const n = series.dates.length;

  // Features depend on params, so cache one FeatureSet per distinct config.
  const featureCache = new Map<string, FeatureSet>();
  const featuresFor = (p: StrategyParams): FeatureSet => {
    const key = `${p.betaWindow}|${p.residHorizon}|${p.zWindow}|${p.useResidual}`;
    let f = featureCache.get(key);
    if (!f) {
      f = computeFeatures(series, p);
      featureCache.set(key, f);
    }
    return f;
  };

  const folds: Fold[] = [];
  const oosDates: string[] = [];
  const oosReturns: number[] = [];
  const oosTrades: Trade[] = [];
  const isSharpes: number[] = [];

  let trainStart = opts.warmupBars;
  let foldIndex = 0;

  while (trainStart + opts.trainBars + opts.testBars <= n) {
    const trainEnd = trainStart + opts.trainBars - 1;
    const testStart = trainEnd + 1;
    const testEnd = Math.min(testStart + opts.testBars - 1, n - 1);

    // ---- in-sample selection ------------------------------------------------
    let best: StrategyParams | null = null;
    let bestScore = -Infinity;
    let bestSharpe = 0;
    for (const p of grid) {
      const f = featuresFor(p);
      const r = runBacktest(f, p, { costs, fromIndex: trainStart, toIndex: trainEnd });
      const m = computeMetrics(r);
      const score = objective(m);
      if (score > bestScore) {
        bestScore = score;
        best = p;
        bestSharpe = m.sharpe;
      }
    }
    if (!best) break;

    // ---- out-of-sample evaluation, parameters frozen ------------------------
    const fOos = featuresFor(best);
    const oos = runBacktest(fOos, best, { costs, fromIndex: testStart, toIndex: testEnd });
    const oosM = computeMetrics(oos);

    folds.push({
      index: foldIndex++,
      trainStart: series.dates[trainStart],
      trainEnd: series.dates[trainEnd],
      testStart: series.dates[testStart],
      testEnd: series.dates[testEnd],
      chosen: best,
      isSharpe: bestSharpe,
      oosSharpe: oosM.sharpe,
      oosReturn: oosM.totalReturn,
      oosTrades: oosM.trades,
      oosMaxDD: oosM.maxDrawdown,
    });
    isSharpes.push(bestSharpe);

    oosDates.push(...oos.dates);
    oosReturns.push(...oos.returns);
    oosTrades.push(...oos.trades);

    trainStart += opts.testBars;
  }

  // Stitch the disjoint test windows into one compounding curve.
  const oosEquity: number[] = [];
  let eq = 10_000;
  for (const r of oosReturns) {
    eq *= 1 + (Number.isFinite(r) ? r : 0);
    oosEquity.push(eq);
  }

  const stitched: BacktestResult = {
    dates: oosDates,
    equity: oosEquity,
    returns: oosReturns,
    exposure: oosReturns.map(() => 0),
    trades: oosTrades,
    initialEquity: 10_000,
    finalEquity: oosEquity.length ? oosEquity[oosEquity.length - 1] : 10_000,
    totalCosts: oosTrades.reduce((a, t) => a + t.costs, 0),
    timeInMarket:
      oosDates.length > 0
        ? oosTrades.reduce((a, t) => a + t.barsHeld, 0) / oosDates.length
        : 0,
  };
  const metrics = computeMetrics(stitched);
  const meanIsSharpe = isSharpes.length
    ? isSharpes.reduce((a, b) => a + b, 0) / isSharpes.length
    : 0;

  return {
    folds,
    oosDates,
    oosReturns,
    oosEquity,
    oosTrades,
    metrics,
    meanIsSharpe,
    efficiency: meanIsSharpe > 0 ? metrics.sharpe / meanIsSharpe : 0,
    foldsPositive: folds.filter((f) => f.oosReturn > 0).length,
  };
}

export { maxDrawdown };
