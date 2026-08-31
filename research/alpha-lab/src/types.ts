/**
 * Core types for the DAPPR Alpha Lab research harness.
 *
 * The harness is dependency-free on purpose: it runs with `npx tsx` and no
 * install step, so a reviewer can reproduce every number in the research
 * report from a clean checkout.
 */

export interface Bar {
  /** ISO date, `YYYY-MM-DD` for daily bars. */
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** Two price series aligned onto a common, gap-free date index. */
export interface AlignedSeries {
  dates: string[];
  /** Traded instrument (the alt). */
  asset: Bar[];
  /** Risk factor used to explain the alt's returns (BTC). */
  factor: Bar[];
}

/** Everything the signal layer derives from `AlignedSeries`, index-aligned. */
export interface FeatureSet {
  dates: string[];
  close: number[];
  open: number[];
  high: number[];
  low: number[];
  volume: number[];
  /** Log return of the asset, r_t = ln(C_t / C_{t-1}). */
  rAsset: number[];
  /** Log return of the factor. */
  rFactor: number[];
  /** Rolling OLS slope of rAsset on rFactor over `betaWindow`. */
  beta: number[];
  /** Rolling OLS intercept. */
  alpha: number[];
  /** R^2 of the rolling factor regression: how much BTC explains. */
  rSquared: number[];
  /** Residual return: eps_t = rAsset_t - alpha_t - beta_t * rFactor_t. */
  resid: number[];
  /** Residual Strength Score: z-score of the K-bar residual sum. */
  rss: number[];
  /** Participation Ratio: z-score of log volume vs its own rolling mean. */
  par: number[];
  /** Rolling stdev of beta -- high means the factor model is unstable. */
  betaInstability: number[];
  /** Annualised realised volatility of the asset. */
  realizedVol: number[];
  /** Rolling percentile rank (0..1) of realizedVol. */
  volPercentile: number[];
  /** Wilder ATR, in price units. */
  atr: number[];
}

export type Mode = 'continuation' | 'reversion' | 'flat';

export interface StrategyParams {
  /** Lookback for the rolling factor regression. */
  betaWindow: number;
  /** Horizon over which residuals are accumulated into the momentum score. */
  residHorizon: number;
  /** Lookback for standardising the residual sum and the volume. */
  zWindow: number;
  /** |RSS| entry threshold. */
  rssEntry: number;
  /** |RSS| exit band -- signal decay exit. */
  rssExit: number;
  /** PAR above this => informed participation => continuation. */
  parHigh: number;
  /** PAR below this => thin participation => reversion. */
  parLow: number;
  /** Stand aside when betaInstability exceeds this percentile (0..1). */
  maxBetaInstabilityPct: number;
  /** Stand aside when volPercentile exceeds this (0..1). */
  maxVolPercentile: number;
  /** Stop loss in ATR multiples. */
  atrStop: number;
  /** Trailing take-profit in ATR multiples (0 disables). */
  atrTrail: number;
  /** Hard time stop in bars. */
  maxHoldBars: number;
  /** Fraction of equity risked per trade (used for vol-targeted sizing). */
  riskPerTrade: number;
  /** Cap on notional exposure as a multiple of equity. */
  maxLeverage: number;
  /** Enable short trades (perp) or long-only (spot). */
  allowShorts: boolean;
  /** Enable the reversion leg (low-participation fade). */
  enableReversion: boolean;
  /** Enable the continuation leg (high-participation follow). */
  enableContinuation: boolean;
  /**
   * When false the "residual" collapses to the raw asset return, i.e. the
   * factor regression is bypassed entirely. This is the ablation switch that
   * tests whether beta-neutralisation is actually the source of the edge.
   */
  useResidual: boolean;
}

export interface CostModel {
  /** Exchange fee per side, in basis points of notional. */
  feeBps: number;
  /** Slippage per side, in basis points. */
  slippageBps: number;
  /** Annualised funding/borrow drag applied to open notional, in bps. */
  fundingBpsPerYear: number;
}

export interface Trade {
  entryIndex: number;
  exitIndex: number;
  entryDate: string;
  exitDate: string;
  direction: 1 | -1;
  mode: Mode;
  entryPrice: number;
  exitPrice: number;
  qty: number;
  /** Realised P&L in quote currency, net of all costs. */
  pnl: number;
  /** Return on the equity at risk, net. */
  returnPct: number;
  costs: number;
  barsHeld: number;
  exitReason: 'signal' | 'stop' | 'trail' | 'time' | 'regime' | 'eod';
  mfe: number;
  mae: number;
}

export interface BacktestResult {
  dates: string[];
  /** Mark-to-market equity, starting at `initialEquity`. */
  equity: number[];
  /** Per-bar strategy return (fraction). */
  returns: number[];
  /** Signed target exposure per bar, in units of equity. */
  exposure: number[];
  trades: Trade[];
  initialEquity: number;
  finalEquity: number;
  totalCosts: number;
  /** Fraction of bars with a non-zero position. */
  timeInMarket: number;
}

export interface Metrics {
  totalReturn: number;
  cagr: number;
  volatility: number;
  sharpe: number;
  sortino: number;
  calmar: number;
  maxDrawdown: number;
  maxDrawdownDuration: number;
  winRate: number;
  profitFactor: number;
  payoffRatio: number;
  expectancy: number;
  trades: number;
  avgBarsHeld: number;
  timeInMarket: number;
  turnover: number;
  bestTrade: number;
  worstTrade: number;
  /** Sharpe of buy & hold on the same window, for reference. */
  exposureAdjSharpe: number;
}
