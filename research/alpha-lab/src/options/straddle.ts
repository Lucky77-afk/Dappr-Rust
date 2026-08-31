/**
 * "Gamma Rent" -- the Nifty option-buying study.
 *
 * THE MECHANISM
 * An option buyer pays theta by the calendar and gets paid only for variance
 * that actually arrives. Because the premium is priced off prevailing implied
 * volatility, the buyer's real question is never "will Nifty move?" but
 *
 *      does the move DELIVERED exceed the RENT PAID for the right to it?
 *
 * Both sides of that ratio are measurable. The rent is the straddle premium,
 * which scales with IV. The delivery is next period's absolute move. On 17
 * years of Nifty weekly data the ratio of delivered move to trailing realised
 * volatility is ~1.2x after a quiet stretch and ~0.65x after a violent one --
 * the opposite ordering to the absolute move, which is larger after violence.
 *
 * That inversion is the entire edge, and it is invisible to any indicator that
 * looks at price alone: the absolute move says buy after volatility, the rent
 * ratio says buy after calm.
 *
 * THE IV FLOOR
 * The obvious attack on this thesis is that implied volatility does not fall as
 * far as realised volatility does. India VIX has an empirical floor near 10-11
 * even when realised vol prints 7-8, so the regime the strategy targets is
 * exactly where you are overpaying relative to realised. That floor is modelled
 * explicitly below, because leaving it out would flatter the result precisely
 * where the strategy claims to work.
 */

import { quantile, rollingPercentileRank, rollingStdev, stdev } from '../stats.js';
import { straddle } from './blackscholes.js';
import {
  DEFAULT_INDIA_COSTS, NIFTY_SPEC, buyCost, expiryCost, sellCost,
  type ContractSpec, type IndiaOptionCosts,
} from './indiacosts.js';
import type { Bar } from '../types.js';

/** Bars per year for the series being traded. 52 for weekly, 252 for daily. */
export const WEEKS_PER_YEAR = 52;

export interface StraddleParams {
  /** Trailing bars used to estimate realised volatility. */
  volWindow: number;
  /** Bars over which that volatility is ranked into a percentile. */
  rankWindow: number;
  /** Enter only when the volatility percentile is at or below this. */
  maxVolPercentile: number;
  /** IV = max(ivFloor, ivMultiple x trailing realised vol). */
  ivMultiple: number;
  /** Hard floor on implied vol, annualised. India VIX rarely prints below ~0.10. */
  ivFloor: number;
  /** Bars held. 1 = buy at this close, settle at the next (weekly expiry). */
  holdBars: number;
  /** Fraction of equity spent on premium per trade. */
  riskPerTrade: number;
  /** Take profit at this multiple of premium paid (0 = hold to expiry). */
  takeProfitMult: number;
  /** Cut the position if it loses this fraction of premium (0 = no stop). */
  stopLossFrac: number;
  /** Risk-free rate used in the pricing model. */
  rate: number;
  /** Trade every bar regardless of regime -- the control condition. */
  ignoreRegime: boolean;
  /** Invert the gate: trade only the HIGH volatility regime. */
  invertRegime: boolean;
}

export const DEFAULT_STRADDLE_PARAMS: StraddleParams = {
  volWindow: 8,
  rankWindow: 104,
  maxVolPercentile: 0.2,
  ivMultiple: 1.15,
  ivFloor: 0.10,
  holdBars: 1,
  riskPerTrade: 0.02,
  takeProfitMult: 0,
  stopLossFrac: 0,
  rate: 0.065,
  ignoreRegime: false,
  invertRegime: false,
};

export interface StraddleFeatures {
  dates: string[];
  close: number[];
  /** Log return of the underlying, bar to bar. */
  ret: number[];
  /** Annualised realised volatility over `volWindow`. */
  rv: number[];
  /** Percentile rank of rv within `rankWindow`. */
  rvPercentile: number[];
  /** Modelled implied volatility actually charged at entry. */
  iv: number[];
  /** IV divided by realised vol -- what the buyer is overpaying. */
  ivRvRatio: number[];
  /** Straddle premium as a fraction of spot. */
  premiumFrac: number[];
  /** The move needed by expiry just to return the premium, fraction of spot. */
  breakeven: number[];
  /** Realised |move| over the following `holdBars`, fraction of spot. */
  forwardMove: number[];
  /** forwardMove / breakeven. Above 1.0 the trade paid its rent. */
  rentRatio: number[];
}

export function computeStraddleFeatures(
  bars: Bar[],
  p: StraddleParams,
  periodsPerYear = WEEKS_PER_YEAR,
): StraddleFeatures {
  const n = bars.length;
  const dates = bars.map((b) => b.date);
  const close = bars.map((b) => b.close);

  const ret = new Array<number>(n).fill(NaN);
  for (let i = 1; i < n; i++) {
    if (close[i] > 0 && close[i - 1] > 0) ret[i] = Math.log(close[i] / close[i - 1]);
  }

  const rvRaw = rollingStdev(ret, p.volWindow);
  const rv = rvRaw.map((v) => (Number.isFinite(v) ? v * Math.sqrt(periodsPerYear) : NaN));
  const rvPercentile = rollingPercentileRank(rv, p.rankWindow);

  const t = p.holdBars / periodsPerYear;
  const iv = new Array<number>(n).fill(NaN);
  const ivRvRatio = new Array<number>(n).fill(NaN);
  const premiumFrac = new Array<number>(n).fill(NaN);
  const breakeven = new Array<number>(n).fill(NaN);
  const forwardMove = new Array<number>(n).fill(NaN);
  const rentRatio = new Array<number>(n).fill(NaN);

  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(rv[i]) || !(close[i] > 0)) continue;
    const impliedVol = Math.max(p.ivFloor, p.ivMultiple * rv[i]);
    iv[i] = impliedVol;
    ivRvRatio[i] = rv[i] > 0 ? impliedVol / rv[i] : NaN;

    const px = straddle({ s: close[i], k: close[i], t, iv: impliedVol, r: p.rate }).price;
    premiumFrac[i] = px / close[i];
    breakeven[i] = px / close[i];

    const j = i + p.holdBars;
    if (j < n && close[j] > 0) {
      forwardMove[i] = Math.abs(close[j] - close[i]) / close[i];
      rentRatio[i] = breakeven[i] > 0 ? forwardMove[i] / breakeven[i] : NaN;
    }
  }

  return {
    dates, close, ret, rv, rvPercentile, iv, ivRvRatio,
    premiumFrac, breakeven, forwardMove, rentRatio,
  };
}

/** Is bar i a valid entry under the regime gate? */
export function straddleSignal(f: StraddleFeatures, i: number, p: StraddleParams): boolean {
  if (!Number.isFinite(f.rv[i]) || !Number.isFinite(f.premiumFrac[i])) return false;
  if (p.ignoreRegime) return true;
  const pct = f.rvPercentile[i];
  if (!Number.isFinite(pct)) return false;
  return p.invertRegime ? pct >= 1 - p.maxVolPercentile : pct <= p.maxVolPercentile;
}

export interface StraddleTrade {
  entryIndex: number;
  entryDate: string;
  exitDate: string;
  spotEntry: number;
  spotExit: number;
  /** Absolute move as a fraction of spot. */
  move: number;
  iv: number;
  rv: number;
  /** Premium paid per unit, in index points. */
  premium: number;
  /** Breakeven move as a fraction of spot. */
  breakeven: number;
  lots: number;
  qty: number;
  /** Gross settlement value of the straddle at exit, per unit. */
  settlement: number;
  costs: number;
  /** Net rupee P&L. */
  pnl: number;
  /** Net P&L as a fraction of premium outlay -- the buyer's return on risk. */
  returnOnPremium: number;
  exitReason: 'expiry' | 'take-profit' | 'stop';
}

export interface StraddleResult {
  dates: string[];
  equity: number[];
  returns: number[];
  trades: StraddleTrade[];
  initialEquity: number;
  finalEquity: number;
  totalCosts: number;
  totalPremiumPaid: number;
  /** Fraction of bars that produced a trade. */
  hitRate: number;
}

/**
 * Backtests the strategy on a bar series.
 *
 * Execution model: the signal is read on the close of bar i using only data up
 * to i, the straddle is bought at that same close (options are quoted
 * continuously, so there is no next-open gap for the premium), and it settles
 * at the close of bar i + holdBars. Intrabar management is deliberately absent
 * at weekly resolution -- take-profit and stop are evaluated only at the bar
 * close, so a weekly run cannot claim intraweek precision it does not have.
 */
export function runStraddleBacktest(
  f: StraddleFeatures,
  p: StraddleParams = DEFAULT_STRADDLE_PARAMS,
  opts: {
    initialEquity?: number;
    costs?: IndiaOptionCosts;
    spec?: ContractSpec;
    fromIndex?: number;
    toIndex?: number;
    signalOverride?: (i: number) => boolean;
  } = {},
): StraddleResult {
  const cfg = opts.costs ?? DEFAULT_INDIA_COSTS;
  const spec = opts.spec ?? NIFTY_SPEC;
  const initialEquity = opts.initialEquity ?? 1_000_000; // 10 lakh
  const from = Math.max(0, opts.fromIndex ?? 0);
  const to = Math.min(f.dates.length - 1, opts.toIndex ?? f.dates.length - 1);

  let equity = initialEquity;
  let totalCosts = 0;
  let totalPremiumPaid = 0;
  let signals = 0;
  let bars = 0;

  const dates: string[] = [];
  const equityCurve: number[] = [];
  const returns: number[] = [];
  const trades: StraddleTrade[] = [];

  let busyUntil = -1;

  for (let i = from; i <= to; i++) {
    bars++;
    const prevEquity = equity;

    const fire = opts.signalOverride ? opts.signalOverride(i) : straddleSignal(f, i, p);
    const j = i + p.holdBars;

    if (fire && i > busyUntil && j <= to && Number.isFinite(f.premiumFrac[i])) {
      signals++;
      const spot = f.close[i];
      const premium = f.premiumFrac[i] * spot; // points, both legs
      // Size by premium outlay, in whole lots -- you cannot buy a third of a lot.
      const budget = equity * p.riskPerTrade;
      const perLotCost = premium * spec.lotSize;
      const lots = Math.floor(budget / perLotCost);

      if (lots >= 1) {
        const qty = lots * spec.lotSize;
        const legPremium = premium / 2;
        const entry = buyCost([legPremium, legPremium], qty, cfg).total;

        // Walk forward to the settlement bar, checking the close-only exits.
        let exitIdx = j;
        let exitReason: StraddleTrade['exitReason'] = 'expiry';
        let settlement = 0;

        for (let k = i + 1; k <= j; k++) {
          const remaining = (j - k) / WEEKS_PER_YEAR;
          const mark =
            k === j
              ? Math.abs(f.close[k] - spot) // at expiry the straddle IS the intrinsic
              : straddle({ s: f.close[k], k: spot, t: remaining, iv: f.iv[i], r: p.rate }).price;
          const pnlFrac = (mark - premium) / premium;
          if (p.takeProfitMult > 0 && pnlFrac >= p.takeProfitMult) {
            exitIdx = k; exitReason = 'take-profit'; settlement = mark; break;
          }
          if (p.stopLossFrac > 0 && pnlFrac <= -p.stopLossFrac) {
            exitIdx = k; exitReason = 'stop'; settlement = mark; break;
          }
          if (k === j) { settlement = mark; }
        }

        // Exiting early is a market sale; holding to expiry is an auto-exercise,
        // which is charged on intrinsic rather than premium.
        const exitCost =
          exitReason === 'expiry'
            ? expiryCost([settlement, 0], qty, cfg).total
            : sellCost([settlement / 2, settlement / 2], qty, cfg).total;

        const gross = (settlement - premium) * qty;
        const costs = entry + exitCost;
        equity += gross - costs;
        totalCosts += costs;
        totalPremiumPaid += premium * qty;

        trades.push({
          entryIndex: i,
          entryDate: f.dates[i],
          exitDate: f.dates[exitIdx],
          spotEntry: spot,
          spotExit: f.close[exitIdx],
          move: Math.abs(f.close[exitIdx] - spot) / spot,
          iv: f.iv[i],
          rv: f.rv[i],
          premium,
          breakeven: f.breakeven[i],
          lots,
          qty,
          settlement,
          costs,
          pnl: gross - costs,
          returnOnPremium: (gross - costs) / (premium * qty),
          exitReason,
        });
        busyUntil = exitIdx;
      }
    }

    dates.push(f.dates[i]);
    equityCurve.push(equity);
    returns.push(prevEquity > 0 ? equity / prevEquity - 1 : 0);
  }

  return {
    dates,
    equity: equityCurve,
    returns,
    trades,
    initialEquity,
    finalEquity: equity,
    totalCosts,
    totalPremiumPaid,
    hitRate: bars > 0 ? signals / bars : 0,
  };
}

/** Descriptive stats used by the report's distribution tables. */
export function moveDistribution(f: StraddleFeatures): {
  median: number; p75: number; p90: number; p95: number; max: number; mean: number; sd: number;
} {
  const v = f.ret.filter(Number.isFinite).map(Math.abs);
  const rets = f.ret.filter(Number.isFinite);
  return {
    median: quantile(v, 0.5),
    p75: quantile(v, 0.75),
    p90: quantile(v, 0.9),
    p95: quantile(v, 0.95),
    max: Math.max(...v),
    mean: v.reduce((a, b) => a + b, 0) / v.length,
    sd: stdev(rets),
  };
}
