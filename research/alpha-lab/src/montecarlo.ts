/**
 * Phase 4 -- Monte Carlo stress testing and overfit detection.
 *
 * Three independent questions, three different resampling schemes:
 *
 *  1. "How bad can the path get?"      -> trade-order bootstrap.
 *     The trades are a sample; their ORDER is an accident of history. Reshuffling
 *     them preserves the edge but destroys the lucky sequencing that flatters a
 *     drawdown figure.
 *
 *  2. "Is the edge robust to the return process?" -> stationary block bootstrap.
 *     Resampling contiguous blocks preserves autocorrelation and volatility
 *     clustering, which an i.i.d. bootstrap would destroy.
 *
 *  3. "Could this be luck?"            -> shuffled-signal null.
 *     Randomly permute the entry signals while holding the number of trades,
 *     the holding periods and the cost model fixed, then re-run the ENGINE.
 *     The resulting Sharpe distribution is the null. If the real Sharpe sits
 *     inside it, there is no evidence of skill -- only of a good market.
 */

import { DEFAULT_COSTS, runBacktest } from './backtest.js';
import { annualisedSharpe, computeMetrics, maxDrawdown } from './metrics.js';
import { makeRng, mean, quantile, stdev } from './stats.js';
import type { BacktestResult, CostModel, FeatureSet, Mode, StrategyParams } from './types.js';

export interface McSummary {
  runs: number;
  medianReturn: number;
  p05Return: number;
  p95Return: number;
  medianMaxDD: number;
  p95MaxDD: number;
  worstMaxDD: number;
  probOfLoss: number;
  /** Probability the path ever draws down more than 25%. */
  probRuin25: number;
  medianSharpe: number;
  /** A representative subset of paths for the report chart. */
  samplePaths: number[][];
}

/** 1. Trade-order bootstrap: same trades, resampled sequence. */
export function tradeOrderMonteCarlo(res: BacktestResult, runs = 5000, seed = 42): McSummary {
  const rng = makeRng(seed);
  const rets = res.trades.map((t) => t.returnPct).filter(Number.isFinite);
  if (rets.length < 3) {
    return emptySummary(runs);
  }
  const finals: number[] = [];
  const dds: number[] = [];
  const paths: number[][] = [];

  for (let k = 0; k < runs; k++) {
    // Sample with replacement: the trade set itself is only a sample.
    const path: number[] = [1];
    let eq = 1;
    for (let i = 0; i < rets.length; i++) {
      const r = rets[Math.floor(rng() * rets.length)];
      eq *= 1 + r;
      path.push(eq);
    }
    finals.push(eq - 1);
    dds.push(maxDrawdown(path).depth);
    if (k < 200) paths.push(path);
  }

  return summarise(runs, finals, dds, paths);
}

/** 2. Stationary block bootstrap over the per-bar return series. */
export function blockBootstrap(
  returns: number[],
  runs = 2000,
  blockLen = 20,
  seed = 7,
): McSummary {
  const rng = makeRng(seed);
  const r = returns.filter(Number.isFinite);
  if (r.length < blockLen * 3) return emptySummary(runs);

  const finals: number[] = [];
  const dds: number[] = [];
  const paths: number[][] = [];
  const sharpes: number[] = [];

  for (let k = 0; k < runs; k++) {
    const series: number[] = [];
    while (series.length < r.length) {
      const start = Math.floor(rng() * (r.length - blockLen));
      for (let j = 0; j < blockLen && series.length < r.length; j++) series.push(r[start + j]);
    }
    const path: number[] = [1];
    let eq = 1;
    for (const x of series) {
      eq *= 1 + x;
      path.push(eq);
    }
    finals.push(eq - 1);
    dds.push(maxDrawdown(path).depth);
    sharpes.push(annualisedSharpe(series));
    if (k < 200) paths.push(path);
  }
  const s = summarise(runs, finals, dds, paths);
  s.medianSharpe = quantile(sharpes, 0.5);
  return s;
}

export interface NullTestResult {
  runs: number;
  observedSharpe: number;
  nullMean: number;
  nullStd: number;
  nullP95: number;
  nullP99: number;
  /** Fraction of random-signal runs that beat the real strategy. */
  pValue: number;
  /** How many null standard deviations above the null mean the real result is. */
  zScore: number;
  nullSharpes: number[];
}

/**
 * 3. Shuffled-signal null. This is the p-hacking detector.
 *
 * We keep the market, the costs, the sizing and the exit logic identical, and
 * replace only the ENTRY DECISION with a random one drawn at the strategy's own
 * observed trade frequency. If a random trader with the same risk plumbing
 * scores what we scored, our features are decoration.
 */
export function shuffledSignalNull(
  f: FeatureSet,
  params: StrategyParams,
  observedSharpe: number,
  observedTradeRate: number,
  runs = 500,
  costs: CostModel = DEFAULT_COSTS,
  seed = 1234,
): NullTestResult {
  const nullSharpes: number[] = [];

  for (let k = 0; k < runs; k++) {
    const rng = makeRng(seed + k * 7919);
    const modes: Mode[] = ['continuation', 'reversion'];
    const override = (i: number) => {
      // Respect the same warm-up as the real signal so the comparison is fair.
      if (!Number.isFinite(f.rss[i]) || !Number.isFinite(f.atr[i])) {
        return { direction: 0 as const, mode: 'flat' as Mode };
      }
      if (rng() > observedTradeRate) return { direction: 0 as const, mode: 'flat' as Mode };
      const dir = rng() > 0.5 ? (1 as const) : params.allowShorts ? (-1 as const) : (1 as const);
      return { direction: dir, mode: modes[Math.floor(rng() * modes.length)] };
    };
    const r = runBacktest(f, params, { costs, signalOverride: override });
    nullSharpes.push(computeMetrics(r).sharpe);
  }

  const valid = nullSharpes.filter(Number.isFinite);
  const m = mean(valid);
  const sd = stdev(valid);
  const beat = valid.filter((s) => s >= observedSharpe).length;

  return {
    runs,
    observedSharpe,
    nullMean: m,
    nullStd: sd,
    nullP95: quantile(valid, 0.95),
    nullP99: quantile(valid, 0.99),
    // (beat + 1) / (runs + 1) is the standard unbiased permutation p-value.
    pValue: (beat + 1) / (valid.length + 1),
    zScore: sd > 1e-9 ? (observedSharpe - m) / sd : 0,
    nullSharpes: valid,
  };
}

function summarise(
  runs: number,
  finals: number[],
  dds: number[],
  paths: number[][],
): McSummary {
  return {
    runs,
    medianReturn: quantile(finals, 0.5),
    p05Return: quantile(finals, 0.05),
    p95Return: quantile(finals, 0.95),
    medianMaxDD: quantile(dds, 0.5),
    p95MaxDD: quantile(dds, 0.05), // 5th percentile of a negative series = deep tail
    worstMaxDD: Math.min(...dds),
    probOfLoss: finals.filter((x) => x <= 0).length / finals.length,
    probRuin25: dds.filter((d) => d <= -0.25).length / dds.length,
    medianSharpe: NaN,
    samplePaths: paths,
  };
}

function emptySummary(runs: number): McSummary {
  return {
    runs,
    medianReturn: NaN, p05Return: NaN, p95Return: NaN,
    medianMaxDD: NaN, p95MaxDD: NaN, worstMaxDD: NaN,
    probOfLoss: NaN, probRuin25: NaN, medianSharpe: NaN,
    samplePaths: [],
  };
}
