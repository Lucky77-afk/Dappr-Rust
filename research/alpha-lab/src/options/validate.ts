/**
 * Validation layer for the straddle study: walk-forward, resampling and a
 * random-entry null.
 *
 * The design follows the lesson from the previous study in this repo -- the
 * walk-forward runs in two arms, one that re-selects parameters on every fold
 * and one that never does, because re-selection on a thin trade count is
 * frequently worse than not optimising at all.
 */

import { makeRng, mean, quantile, stdev } from '../stats.js';
import { maxDrawdown } from '../metrics.js';
import {
  computeStraddleFeatures, runStraddleBacktest, straddleSignal,
  type StraddleParams, type StraddleTrade,
} from './straddle.js';
import type { IndiaOptionCosts } from './indiacosts.js';
import type { Bar } from '../types.js';

export interface EdgeStats {
  n: number;
  /** Mean net return on premium outlay, per trade. */
  avgReturn: number;
  medianReturn: number;
  sd: number;
  /** t-statistic of the mean against zero. */
  tStat: number;
  winRate: number;
  /** Sum of wins / |sum of losses|. */
  profitFactor: number;
  best: number;
  worst: number;
}

export function edgeStats(trades: StraddleTrade[]): EdgeStats {
  const r = trades.map((t) => t.returnOnPremium).filter(Number.isFinite);
  const n = r.length;
  if (n === 0) {
    return { n: 0, avgReturn: NaN, medianReturn: NaN, sd: NaN, tStat: NaN,
      winRate: NaN, profitFactor: NaN, best: NaN, worst: NaN };
  }
  const m = mean(r);
  const sd = n > 1 ? stdev(r) : NaN;
  const wins = r.filter((x) => x > 0);
  const losses = r.filter((x) => x <= 0);
  const gl = Math.abs(losses.reduce((a, b) => a + b, 0));
  return {
    n,
    avgReturn: m,
    medianReturn: quantile(r, 0.5),
    sd,
    tStat: n > 2 && sd > 0 ? m / (sd / Math.sqrt(n)) : NaN,
    winRate: wins.length / n,
    profitFactor: gl > 0 ? wins.reduce((a, b) => a + b, 0) / gl : Infinity,
    best: Math.max(...r),
    worst: Math.min(...r),
  };
}

export interface WfFold {
  trainStart: string; trainEnd: string;
  testStart: string; testEnd: string;
  chosen: Partial<StraddleParams>;
  isAvg: number;
  oosAvg: number;
  oosTrades: number;
}

export interface WfResult {
  folds: WfFold[];
  oosTrades: StraddleTrade[];
  stats: EdgeStats;
  meanIsAvg: number;
  foldsPositive: number;
}

/**
 * Rolling walk-forward. Pass a single-element grid to freeze the parameters and
 * get a pure out-of-sample track record with no selection at all.
 */
export function walkForwardStraddle(
  bars: Bar[],
  grid: StraddleParams[],
  opts: { trainBars: number; testBars: number; warmupBars: number; costs?: IndiaOptionCosts },
): WfResult {
  const n = bars.length;
  const cache = new Map<string, ReturnType<typeof computeStraddleFeatures>>();
  const featuresFor = (p: StraddleParams) => {
    const key = `${p.volWindow}|${p.rankWindow}|${p.ivMultiple}|${p.ivFloor}|${p.holdBars}`;
    let f = cache.get(key);
    if (!f) { f = computeStraddleFeatures(bars, p); cache.set(key, f); }
    return f;
  };

  const folds: WfFold[] = [];
  const oosTrades: StraddleTrade[] = [];
  const isAvgs: number[] = [];
  let trainStart = opts.warmupBars;

  while (trainStart + opts.trainBars + opts.testBars <= n) {
    const trainEnd = trainStart + opts.trainBars - 1;
    const testStart = trainEnd + 1;
    const testEnd = Math.min(testStart + opts.testBars - 1, n - 1);

    let best: StraddleParams | null = null;
    let bestScore = -Infinity;
    for (const p of grid) {
      const r = runStraddleBacktest(featuresFor(p), p, {
        costs: opts.costs, fromIndex: trainStart, toIndex: trainEnd,
      });
      const s = edgeStats(r.trades);
      // Require a minimum sample so a two-trade fluke cannot win the fold.
      const score = s.n >= 4 && Number.isFinite(s.avgReturn) ? s.avgReturn : -Infinity;
      if (score > bestScore) { bestScore = score; best = p; }
    }
    if (!best) break;

    const oos = runStraddleBacktest(featuresFor(best), best, {
      costs: opts.costs, fromIndex: testStart, toIndex: testEnd,
    });
    const os = edgeStats(oos.trades);
    folds.push({
      trainStart: bars[trainStart].date, trainEnd: bars[trainEnd].date,
      testStart: bars[testStart].date, testEnd: bars[testEnd].date,
      chosen: {
        volWindow: best.volWindow,
        maxVolPercentile: best.maxVolPercentile,
        ivMultiple: best.ivMultiple,
      },
      isAvg: bestScore,
      oosAvg: os.avgReturn,
      oosTrades: os.n,
    });
    if (Number.isFinite(bestScore)) isAvgs.push(bestScore);
    oosTrades.push(...oos.trades);
    trainStart += opts.testBars;
  }

  return {
    folds,
    oosTrades,
    stats: edgeStats(oosTrades),
    meanIsAvg: isAvgs.length ? mean(isAvgs) : NaN,
    foldsPositive: folds.filter((f) => f.oosAvg > 0).length,
  };
}

export interface NullResult {
  runs: number;
  observed: number;
  nullMean: number;
  nullStd: number;
  pValue: number;
  zScore: number;
  nullAvgs: number[];
}

/**
 * Random-entry null. Buys straddles on randomly chosen weeks at the same
 * frequency as the real strategy, with identical pricing, sizing and costs.
 * Whatever this distribution reaches is what an uninformed buyer gets, so the
 * strategy has to clear it to have said anything.
 */
export function randomEntryNull(
  bars: Bar[],
  p: StraddleParams,
  observed: number,
  runs = 2000,
  costs?: IndiaOptionCosts,
  seed = 20260831,
): NullResult {
  const f = computeStraddleFeatures(bars, p);
  // Match the real strategy's entry frequency among eligible (warmed-up) bars.
  let eligible = 0;
  let fired = 0;
  for (let i = 0; i < bars.length; i++) {
    if (!Number.isFinite(f.rvPercentile[i]) || !Number.isFinite(f.premiumFrac[i])) continue;
    eligible++;
    if (straddleSignal(f, i, p)) fired++;
  }
  const rate = eligible > 0 ? fired / eligible : 0;

  const avgs: number[] = [];
  for (let k = 0; k < runs; k++) {
    const rng = makeRng(seed + k * 7919);
    const r = runStraddleBacktest(f, p, {
      costs,
      signalOverride: (i) => {
        if (!Number.isFinite(f.rvPercentile[i]) || !Number.isFinite(f.premiumFrac[i])) return false;
        return rng() < rate;
      },
    });
    const s = edgeStats(r.trades);
    if (Number.isFinite(s.avgReturn)) avgs.push(s.avgReturn);
  }

  const m = mean(avgs);
  const sd = stdev(avgs);
  const beat = avgs.filter((a) => a >= observed).length;
  return {
    runs,
    observed,
    nullMean: m,
    nullStd: sd,
    pValue: (beat + 1) / (avgs.length + 1),
    zScore: sd > 1e-12 ? (observed - m) / sd : 0,
    nullAvgs: avgs,
  };
}

export interface McResult {
  runs: number;
  medianReturn: number;
  p05Return: number;
  p95Return: number;
  medianMaxDD: number;
  worstMaxDD: number;
  probOfLoss: number;
  probRuin30: number;
  samplePaths: number[][];
}

/**
 * Trade-order bootstrap on the per-trade returns, compounded at the strategy's
 * own premium-allocation rate. Option buying is heavily right-skewed -- a
 * handful of trades carry the result -- so the ordering risk is worth more here
 * than in a symmetric strategy.
 */
export function tradeBootstrap(
  trades: StraddleTrade[],
  allocation: number,
  runs = 5000,
  seed = 99,
): McResult {
  const rng = makeRng(seed);
  const r = trades.map((t) => t.returnOnPremium).filter(Number.isFinite);
  if (r.length < 3) {
    return { runs, medianReturn: NaN, p05Return: NaN, p95Return: NaN, medianMaxDD: NaN,
      worstMaxDD: NaN, probOfLoss: NaN, probRuin30: NaN, samplePaths: [] };
  }
  const finals: number[] = [];
  const dds: number[] = [];
  const paths: number[][] = [];
  for (let k = 0; k < runs; k++) {
    const path = [1];
    let eq = 1;
    for (let i = 0; i < r.length; i++) {
      eq *= 1 + allocation * r[Math.floor(rng() * r.length)];
      path.push(eq);
    }
    finals.push(eq - 1);
    dds.push(maxDrawdown(path).depth);
    if (k < 120) paths.push(path.map((v) => +v.toFixed(6)));
  }
  return {
    runs,
    medianReturn: quantile(finals, 0.5),
    p05Return: quantile(finals, 0.05),
    p95Return: quantile(finals, 0.95),
    medianMaxDD: quantile(dds, 0.5),
    worstMaxDD: Math.min(...dds),
    probOfLoss: finals.filter((x) => x <= 0).length / finals.length,
    probRuin30: dds.filter((d) => d <= -0.3).length / dds.length,
    samplePaths: paths,
  };
}

/** Rent ratio and outcome grouped by trailing-volatility percentile. */
export function bucketByVolRegime(
  bars: Bar[],
  p: StraddleParams,
  edges: number[] = [0, 0.2, 0.4, 0.6, 0.8, 1.0001],
): Array<{ lo: number; hi: number; n: number; rentRatio: number; paidRent: number;
  avgMove: number; avgBreakeven: number; avgIvRv: number }> {
  const f = computeStraddleFeatures(bars, p);
  const out = [];
  for (let b = 0; b < edges.length - 1; b++) {
    const lo = edges[b];
    const hi = edges[b + 1];
    const rows: number[] = [];
    const moves: number[] = [];
    const bes: number[] = [];
    const ivrv: number[] = [];
    for (let i = 0; i < f.dates.length; i++) {
      const pc = f.rvPercentile[i];
      if (!Number.isFinite(pc) || pc < lo || pc >= hi) continue;
      if (!Number.isFinite(f.rentRatio[i])) continue;
      rows.push(f.rentRatio[i]);
      moves.push(f.forwardMove[i]);
      bes.push(f.breakeven[i]);
      ivrv.push(f.ivRvRatio[i]);
    }
    out.push({
      lo, hi,
      n: rows.length,
      rentRatio: rows.length ? mean(rows) : NaN,
      paidRent: rows.length ? rows.filter((x) => x > 1).length / rows.length : NaN,
      avgMove: moves.length ? mean(moves) : NaN,
      avgBreakeven: bes.length ? mean(bes) : NaN,
      avgIvRv: ivrv.length ? mean(ivrv) : NaN,
    });
  }
  return out;
}
