/**
 * Phase 2 -- feature engineering.
 *
 * The whole strategy rests on one decomposition. An altcoin's daily return is
 * mostly a levered echo of Bitcoin:
 *
 *     r_alt,t = alpha_t + beta_t * r_btc,t + eps_t
 *
 * Conventional momentum indicators (RSI, MACD, breakouts) are computed on
 * r_alt, so they mostly measure beta_t * r_btc,t -- the part of the move that
 * carries no asset-specific information. This module isolates eps_t, the
 * residual, and standardises it into a tradable score.
 *
 * LOOK-AHEAD DISCIPLINE: every value at index i is a function of observations
 * at indices <= i only. `rollingOLS`, `rollingZScore` and
 * `rollingPercentileRank` are all trailing-window estimators, and the ATR is
 * Wilder's recursive form. The backtester adds one further bar of delay by
 * filling at the next bar's open.
 */

import {
  TRADING_DAYS,
  atr,
  rollingOLS,
  rollingPercentileRank,
  rollingStdev,
  rollingSum,
  rollingZScore,
} from './stats.js';
import type { AlignedSeries, FeatureSet, StrategyParams } from './types.js';

export const DEFAULT_PARAMS: StrategyParams = {
  betaWindow: 60,
  residHorizon: 5,
  zWindow: 90,
  rssEntry: 1.0,
  rssExit: 0.25,
  parHigh: 0.5,
  parLow: -0.25,
  maxBetaInstabilityPct: 0.9,
  maxVolPercentile: 0.95,
  atrStop: 2.5,
  atrTrail: 4.0,
  maxHoldBars: 15,
  riskPerTrade: 0.02,
  maxLeverage: 1.0,
  allowShorts: true,
  enableReversion: true,
  enableContinuation: true,
  useResidual: true,
};

export const ATR_WINDOW = 14;
export const VOL_WINDOW = 20;
/** Lookback for ranking today's volatility and beta instability historically. */
export const REGIME_WINDOW = 180;

export function computeFeatures(series: AlignedSeries, p: StrategyParams): FeatureSet {
  const n = series.dates.length;
  const close = series.asset.map((b) => b.close);
  const open = series.asset.map((b) => b.open);
  const high = series.asset.map((b) => b.high);
  const low = series.asset.map((b) => b.low);
  const volume = series.asset.map((b) => b.volume);
  const fClose = series.factor.map((b) => b.close);

  const rAsset = logReturns(close);
  const rFactor = logReturns(fClose);

  // --- The factor regression ------------------------------------------------
  const { slope: beta, intercept: alpha, r2: rSquared } = rollingOLS(rAsset, rFactor, p.betaWindow);

  // --- Residual: what BTC does NOT explain ---------------------------------
  // With `useResidual: false` this degenerates to the raw return, which is the
  // control condition for the whole thesis: if raw momentum scores the same,
  // the factor decomposition is adding nothing and the strategy has no reason
  // to exist.
  const resid = new Array<number>(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(rAsset[i])) continue;
    if (!p.useResidual) {
      // Still gated on the regression warm-up so both arms see identical bars.
      if (Number.isFinite(beta[i])) resid[i] = rAsset[i];
      continue;
    }
    if (!Number.isFinite(beta[i]) || !Number.isFinite(rFactor[i])) continue;
    resid[i] = rAsset[i] - alpha[i] - beta[i] * rFactor[i];
  }

  // --- RSS: standardised K-bar residual momentum ---------------------------
  const residSum = rollingSum(resid, p.residHorizon);
  const rss = rollingZScore(residSum, p.zWindow);

  // --- PAR: is anyone actually trading this move? --------------------------
  // Log volume tames the fat right tail so a single blow-off bar does not
  // dominate the standardisation.
  const logVol = volume.map((v) => (v > 0 ? Math.log(v) : NaN));
  const par = rollingZScore(logVol, p.zWindow);

  // --- Regime guards --------------------------------------------------------
  // If beta itself is thrashing, the residual is model error, not alpha.
  const betaInstability = rollingStdev(beta, VOL_WINDOW);
  const realizedVol = rollingStdev(rAsset, VOL_WINDOW).map((v) =>
    Number.isFinite(v) ? v * Math.sqrt(TRADING_DAYS) : NaN,
  );
  const volPercentile = rollingPercentileRank(realizedVol, REGIME_WINDOW);
  const atrSeries = atr(high, low, close, ATR_WINDOW);

  return {
    dates: series.dates,
    close, open, high, low, volume,
    rAsset, rFactor,
    beta, alpha, rSquared,
    resid, rss, par,
    betaInstability,
    realizedVol,
    volPercentile,
    atr: atrSeries,
  };
}

export function logReturns(px: number[]): number[] {
  const out = new Array<number>(px.length).fill(NaN);
  for (let i = 1; i < px.length; i++) {
    if (px[i] > 0 && px[i - 1] > 0) out[i] = Math.log(px[i] / px[i - 1]);
  }
  return out;
}

/** Trailing percentile rank of beta instability, used by the regime guard. */
export function betaInstabilityPercentile(f: FeatureSet): number[] {
  return rollingPercentileRank(f.betaInstability, REGIME_WINDOW);
}

export interface Signal {
  /** -1 short, 0 flat, +1 long. */
  direction: -1 | 0 | 1;
  mode: 'continuation' | 'reversion' | 'flat';
  /** Why the bar produced no trade -- useful for the diagnostics table. */
  block?: 'warmup' | 'weak-signal' | 'dead-zone' | 'vol-regime' | 'beta-regime' | 'disabled' | 'no-short';
}

/**
 * The decision rule. This is the strategy in nine lines:
 *
 *   strong residual move + heavy participation  -> informed rotation, follow it
 *   strong residual move + light participation  -> thin-book noise, fade it
 *   anything else                               -> stand aside
 *
 * The asymmetry is the point. The same |RSS| reading is a buy or a sell
 * depending on PAR, which is why a single-feature momentum or mean-reversion
 * system cannot express it.
 */
export function evaluateSignal(
  f: FeatureSet,
  i: number,
  p: StrategyParams,
  betaInstPct: number[],
): Signal {
  const rss = f.rss[i];
  const par = f.par[i];
  if (!Number.isFinite(rss) || !Number.isFinite(par) || !Number.isFinite(f.atr[i])) {
    return { direction: 0, mode: 'flat', block: 'warmup' };
  }
  if (Math.abs(rss) < p.rssEntry) return { direction: 0, mode: 'flat', block: 'weak-signal' };

  // Regime guards: the factor model has to be trustworthy for a residual to
  // mean anything, and liquidation cascades break every linear assumption.
  if (Number.isFinite(f.volPercentile[i]) && f.volPercentile[i] > p.maxVolPercentile) {
    return { direction: 0, mode: 'flat', block: 'vol-regime' };
  }
  if (Number.isFinite(betaInstPct[i]) && betaInstPct[i] > p.maxBetaInstabilityPct) {
    return { direction: 0, mode: 'flat', block: 'beta-regime' };
  }

  const sign = (rss > 0 ? 1 : -1) as 1 | -1;

  if (par >= p.parHigh) {
    if (!p.enableContinuation) return { direction: 0, mode: 'flat', block: 'disabled' };
    if (sign === -1 && !p.allowShorts) return { direction: 0, mode: 'flat', block: 'no-short' };
    return { direction: sign, mode: 'continuation' };
  }
  if (par <= p.parLow) {
    if (!p.enableReversion) return { direction: 0, mode: 'flat', block: 'disabled' };
    const dir = -sign as 1 | -1;
    if (dir === -1 && !p.allowShorts) return { direction: 0, mode: 'flat', block: 'no-short' };
    return { direction: dir, mode: 'reversion' };
  }

  // Between parLow and parHigh the participation reading is uninformative.
  return { direction: 0, mode: 'flat', block: 'dead-zone' };
}
