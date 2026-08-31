/** Phase 3 -- performance measurement. */

import { TRADING_DAYS, kurtosis, mean, normCdf, skewness, stdev } from './stats.js';
import { turnoverOf } from './backtest.js';
import type { BacktestResult, Metrics } from './types.js';

export function maxDrawdown(equity: number[]): { depth: number; duration: number; peakIdx: number; troughIdx: number } {
  let peak = equity[0] ?? 0;
  let peakIdx = 0;
  let depth = 0;
  let troughIdx = 0;
  let bestPeakIdx = 0;
  let duration = 0;
  let currentStart = 0;

  for (let i = 0; i < equity.length; i++) {
    if (equity[i] > peak) {
      peak = equity[i];
      peakIdx = i;
      currentStart = i;
    }
    const dd = peak > 0 ? equity[i] / peak - 1 : 0;
    if (dd < depth) {
      depth = dd;
      troughIdx = i;
      bestPeakIdx = peakIdx;
    }
    const len = i - currentStart;
    if (len > duration) duration = len;
  }
  return { depth, duration, peakIdx: bestPeakIdx, troughIdx };
}

export function annualisedSharpe(returns: number[], periodsPerYear = TRADING_DAYS): number {
  const r = returns.filter(Number.isFinite);
  if (r.length < 2) return 0;
  const sd = stdev(r);
  if (!Number.isFinite(sd) || sd < 1e-12) return 0;
  return (mean(r) / sd) * Math.sqrt(periodsPerYear);
}

export function annualisedSortino(returns: number[], periodsPerYear = TRADING_DAYS): number {
  const r = returns.filter(Number.isFinite);
  if (r.length < 2) return 0;
  const downside = r.filter((x) => x < 0);
  if (downside.length === 0) return Infinity;
  // Downside deviation about zero, not about the mean.
  const dd = Math.sqrt(downside.reduce((a, x) => a + x * x, 0) / r.length);
  if (dd < 1e-12) return 0;
  return (mean(r) / dd) * Math.sqrt(periodsPerYear);
}

export function computeMetrics(res: BacktestResult, periodsPerYear = TRADING_DAYS): Metrics {
  const returns = res.returns;
  const equity = res.equity;
  const n = returns.length;
  const totalReturn = res.initialEquity > 0 ? res.finalEquity / res.initialEquity - 1 : 0;
  const years = n / periodsPerYear;
  const cagr = years > 0 && res.finalEquity > 0
    ? Math.pow(res.finalEquity / res.initialEquity, 1 / years) - 1
    : 0;

  const dd = maxDrawdown(equity);
  const wins = res.trades.filter((t) => t.pnl > 0);
  const losses = res.trades.filter((t) => t.pnl <= 0);
  const grossWin = wins.reduce((a, t) => a + t.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((a, t) => a + t.pnl, 0));

  const sharpe = annualisedSharpe(returns, periodsPerYear);

  return {
    totalReturn,
    cagr,
    volatility: stdev(returns.filter(Number.isFinite)) * Math.sqrt(periodsPerYear),
    sharpe,
    sortino: annualisedSortino(returns, periodsPerYear),
    calmar: dd.depth < 0 ? cagr / Math.abs(dd.depth) : 0,
    maxDrawdown: dd.depth,
    maxDrawdownDuration: dd.duration,
    winRate: res.trades.length ? wins.length / res.trades.length : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0,
    payoffRatio:
      wins.length && losses.length
        ? mean(wins.map((t) => t.pnl)) / Math.abs(mean(losses.map((t) => t.pnl)))
        : 0,
    expectancy: res.trades.length ? mean(res.trades.map((t) => t.returnPct)) : 0,
    trades: res.trades.length,
    avgBarsHeld: res.trades.length ? mean(res.trades.map((t) => t.barsHeld)) : 0,
    timeInMarket: res.timeInMarket,
    turnover: turnoverOf(res),
    bestTrade: res.trades.length ? Math.max(...res.trades.map((t) => t.returnPct)) : 0,
    worstTrade: res.trades.length ? Math.min(...res.trades.map((t) => t.returnPct)) : 0,
    // Sharpe per unit of capital actually deployed: a strategy that is flat
    // 80% of the time is not the same product as one that is always on.
    exposureAdjSharpe: res.timeInMarket > 0 ? sharpe / Math.sqrt(res.timeInMarket) : 0,
  };
}

/**
 * Buy & hold on the same window, so every table has an honest benchmark.
 */
export function buyHoldMetrics(close: number[], dates: string[], periodsPerYear = TRADING_DAYS): Metrics {
  const equity: number[] = [];
  const returns: number[] = [];
  const base = close[0];
  for (let i = 0; i < close.length; i++) {
    equity.push((close[i] / base) * 10_000);
    returns.push(i === 0 ? 0 : close[i] / close[i - 1] - 1);
  }
  return computeMetrics(
    {
      dates,
      equity,
      returns,
      exposure: close.map(() => 1),
      trades: [],
      initialEquity: 10_000,
      finalEquity: equity[equity.length - 1],
      totalCosts: 0,
      timeInMarket: 1,
    },
    periodsPerYear,
  );
}

/**
 * Probabilistic Sharpe Ratio (Bailey & Lopez de Prado): the probability that
 * the true Sharpe exceeds `benchmark`, correcting for sample length, skew and
 * fat tails. Daily crypto returns are heavily non-normal, so a raw Sharpe on
 * its own overstates confidence.
 */
export function probabilisticSharpe(returns: number[], observedSharpe: number, benchmark = 0): number {
  const r = returns.filter(Number.isFinite);
  const n = r.length;
  if (n < 10) return NaN;
  const g = skewness(r);
  const k = kurtosis(r);
  // Work in per-period Sharpe units.
  const srPeriod = observedSharpe / Math.sqrt(TRADING_DAYS);
  const bmPeriod = benchmark / Math.sqrt(TRADING_DAYS);
  const denom = Math.sqrt(1 - g * srPeriod + ((k - 1) / 4) * srPeriod * srPeriod);
  if (!Number.isFinite(denom) || denom <= 0) return NaN;
  return normCdf(((srPeriod - bmPeriod) * Math.sqrt(n - 1)) / denom);
}

/**
 * Deflated Sharpe Ratio. Testing N parameter sets inflates the best observed
 * Sharpe even under a true null; this discounts for that selection bias.
 * `trialSharpes` is the full distribution of Sharpes from the parameter sweep.
 */
export function deflatedSharpe(
  returns: number[],
  observedSharpe: number,
  trialSharpes: number[],
): { expectedMaxSharpe: number; dsr: number; trials: number } {
  const trials = trialSharpes.filter(Number.isFinite);
  const N = trials.length;
  if (N < 2) return { expectedMaxSharpe: 0, dsr: NaN, trials: N };
  const sdTrials = stdev(trials);
  const EULER = 0.5772156649015329;
  // E[max of N draws] under a normal null, standard extreme-value approximation.
  const zA = invNormCdf(1 - 1 / N);
  const zB = invNormCdf(1 - 1 / (N * Math.E));
  const expectedMax = sdTrials * ((1 - EULER) * zA + EULER * zB);
  const dsr = probabilisticSharpe(returns, observedSharpe, expectedMax);
  return { expectedMaxSharpe: expectedMax, dsr, trials: N };
}

/** Acklam's inverse normal CDF approximation. */
export function invNormCdf(p: number): number {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  let q: number, r: number;
  if (p < pl) {
    q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - pl) {
    q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  q = p - 0.5;
  r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
    (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}
