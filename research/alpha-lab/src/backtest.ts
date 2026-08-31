/**
 * Phase 3 -- event-driven backtester.
 *
 * Execution model, chosen to be pessimistic rather than flattering:
 *   * Signals are read on the CLOSE of bar i using only data <= i.
 *   * Orders fill at the OPEN of bar i+1, plus slippage against us.
 *   * Intrabar stops fill at the stop price, and if a bar gaps through the
 *     stop we fill at the open -- the worse of the two.
 *   * When both the stop and the trail could trigger inside one bar we assume
 *     the stop hit first (no favourable intrabar path assumptions).
 *   * Fees and slippage are charged on entry and exit notional; funding is
 *     accrued daily on open notional.
 *
 * Position sizing is volatility-targeted: risk a fixed fraction of equity
 * across the ATR stop distance, capped by `maxLeverage`. That keeps a 2021
 * trade and a 2025 trade economically comparable instead of letting the
 * high-price years dominate the P&L.
 */

import { DEFAULT_PARAMS, betaInstabilityPercentile, evaluateSignal } from './features.js';
import type {
  BacktestResult, CostModel, FeatureSet, Mode, StrategyParams, Trade,
} from './types.js';

export const DEFAULT_COSTS: CostModel = {
  feeBps: 6,        // taker fee on a major venue
  slippageBps: 4,   // conservative for liquid SOL size
  fundingBpsPerYear: 1000, // ~10%/yr perp funding drag on open notional
};

export interface BacktestOptions {
  initialEquity?: number;
  costs?: CostModel;
  /** Restrict the run to [fromIndex, toIndex] inclusive -- used by walk-forward. */
  fromIndex?: number;
  toIndex?: number;
  /** Override the signal direction per bar (used by the shuffled-signal null). */
  signalOverride?: (i: number) => { direction: -1 | 0 | 1; mode: Mode } | null;
}

interface OpenPosition {
  entryIndex: number;
  entryPrice: number;
  direction: 1 | -1;
  mode: Mode;
  qty: number;
  stop: number;
  trail: number;
  costs: number;
  mfe: number;
  mae: number;
  /** Equity at the moment the position opened, for a clean per-trade return. */
  entryEquity: number;
}

export function runBacktest(
  f: FeatureSet,
  params: StrategyParams = DEFAULT_PARAMS,
  opts: BacktestOptions = {},
): BacktestResult {
  const costs = opts.costs ?? DEFAULT_COSTS;
  const initialEquity = opts.initialEquity ?? 10_000;
  const from = Math.max(1, opts.fromIndex ?? 0);
  const to = Math.min(f.dates.length - 1, opts.toIndex ?? f.dates.length - 1);
  const betaInstPct = betaInstabilityPercentile(f);

  const perSideBps = (costs.feeBps + costs.slippageBps) / 10_000;
  const fundingPerBar = costs.fundingBpsPerYear / 10_000 / 365;

  let equity = initialEquity;
  let pos: OpenPosition | null = null;
  let totalCosts = 0;
  let barsInMarket = 0;
  let turnoverNotional = 0;

  const dates: string[] = [];
  const equityCurve: number[] = [];
  const returns: number[] = [];
  const exposure: number[] = [];
  const trades: Trade[] = [];

  // Order queued on bar i-1, executed at the open of bar i.
  let pending: { direction: -1 | 0 | 1; mode: Mode } | null = null;

  for (let i = from; i <= to; i++) {
    const o = f.open[i];
    const h = f.high[i];
    const l = f.low[i];
    const c = f.close[i];

    // ---- 1. Execute anything queued yesterday, at today's open -------------
    if (pending && pending.direction !== 0 && !pos) {
      const atrVal = f.atr[i - 1];
      if (Number.isFinite(atrVal) && atrVal > 0) {
        const dir = pending.direction as 1 | -1;
        const fill = o * (1 + dir * perSideBps); // slippage always against us
        const stopDist = params.atrStop * atrVal;
        // Vol-targeted size, then clamp to the leverage cap.
        let qty = (equity * params.riskPerTrade) / stopDist;
        const maxQty = (equity * params.maxLeverage) / fill;
        if (qty > maxQty) qty = maxQty;
        if (qty * fill > 1e-8) {
          const entryCost = qty * fill * (costs.feeBps / 10_000);
          equity -= entryCost;
          totalCosts += entryCost;
          turnoverNotional += qty * fill;
          pos = {
            entryIndex: i,
            entryPrice: fill,
            direction: dir,
            mode: pending.mode,
            qty,
            stop: dir === 1 ? fill - stopDist : fill + stopDist,
            trail: dir === 1 ? -Infinity : Infinity,
            costs: entryCost,
            mfe: 0,
            mae: 0,
            entryEquity: equity + entryCost,
          };
        }
      }
    }
    pending = null;

    // ---- 2. Mark the open position and test the intrabar exits -------------
    let exitReason: Trade['exitReason'] | null = null;
    let exitPrice = c;

    if (pos) {
      barsInMarket++;
      const dir = pos.direction;

      // Funding accrues on open notional every bar we hold.
      const funding = pos.qty * c * fundingPerBar;
      equity -= funding;
      totalCosts += funding;
      pos.costs += funding;

      const favourable = dir === 1 ? h - pos.entryPrice : pos.entryPrice - l;
      const adverse = dir === 1 ? pos.entryPrice - l : h - pos.entryPrice;
      pos.mfe = Math.max(pos.mfe, favourable / pos.entryPrice);
      pos.mae = Math.max(pos.mae, adverse / pos.entryPrice);

      // Stop first: never assume the favourable leg of the intrabar path.
      const stopHit = dir === 1 ? l <= pos.stop : h >= pos.stop;
      if (stopHit) {
        // A gap through the stop fills at the open, which is worse.
        exitPrice = dir === 1 ? Math.min(pos.stop, o) : Math.max(pos.stop, o);
        exitReason = 'stop';
      } else if (params.atrTrail > 0) {
        const atrVal = f.atr[i];
        if (Number.isFinite(atrVal) && atrVal > 0) {
          const candidate = dir === 1 ? c - params.atrTrail * atrVal : c + params.atrTrail * atrVal;
          pos.trail = dir === 1 ? Math.max(pos.trail, candidate) : Math.min(pos.trail, candidate);
          const trailHit = dir === 1 ? l <= pos.trail : h >= pos.trail;
          // The trail only arms once it is better than the initial stop.
          const armed = dir === 1 ? pos.trail > pos.stop : pos.trail < pos.stop;
          if (armed && trailHit) {
            exitPrice = dir === 1 ? Math.min(pos.trail, o) : Math.max(pos.trail, o);
            exitReason = 'trail';
          }
        }
      }
    }

    // ---- 3. Read the signal on this close ---------------------------------
    const override = opts.signalOverride ? opts.signalOverride(i) : null;
    const sig = override ?? evaluateSignal(f, i, params, betaInstPct);

    if (pos && !exitReason) {
      const held = i - pos.entryIndex;
      const rss = f.rss[i];
      const decayed = Number.isFinite(rss) && Math.abs(rss) < params.rssExit;
      const flipped = sig.direction !== 0 && sig.direction !== pos.direction;
      if (held >= params.maxHoldBars) {
        exitReason = 'time';
        exitPrice = c;
      } else if (decayed || flipped) {
        exitReason = 'signal';
        exitPrice = c;
      }
    }

    // Close out on the final bar so no trade is left marked-to-market.
    if (pos && !exitReason && i === to) {
      exitReason = 'eod';
      exitPrice = c;
    }

    // ---- 4. Book the exit --------------------------------------------------
    if (pos && exitReason) {
      const dir = pos.direction;
      const fill = exitPrice * (1 - dir * perSideBps);
      const exitCost = pos.qty * fill * (costs.feeBps / 10_000);
      const gross = (fill - pos.entryPrice) * pos.qty * dir;
      equity += gross - exitCost;
      totalCosts += exitCost;
      turnoverNotional += pos.qty * fill;
      const tradeCosts = pos.costs + exitCost;
      trades.push({
        entryIndex: pos.entryIndex,
        exitIndex: i,
        entryDate: f.dates[pos.entryIndex],
        exitDate: f.dates[i],
        direction: dir,
        mode: pos.mode,
        entryPrice: pos.entryPrice,
        exitPrice: fill,
        qty: pos.qty,
        pnl: gross - tradeCosts,
        returnPct: (gross - tradeCosts) / (pos.entryEquity || initialEquity),
        costs: tradeCosts,
        barsHeld: i - pos.entryIndex,
        exitReason,
        mfe: pos.mfe,
        mae: pos.mae,
      });
      pos = null;
    }

    // ---- 5. Mark to market and queue tomorrow's order ----------------------
    let mtm = equity;
    if (pos) {
      mtm = equity + (c - pos.entryPrice) * pos.qty * pos.direction;
    }

    if (!pos && sig.direction !== 0) pending = { direction: sig.direction, mode: sig.mode };

    dates.push(f.dates[i]);
    equityCurve.push(mtm);
    const prevMtm = equityCurve.length > 1 ? equityCurve[equityCurve.length - 2] : initialEquity;
    returns.push(prevMtm > 0 ? mtm / prevMtm - 1 : 0);
    exposure.push(pos ? (pos.direction * pos.qty * c) / (mtm || 1) : 0);
  }

  const n = dates.length;
  return {
    dates,
    equity: equityCurve,
    returns,
    exposure,
    trades,
    initialEquity,
    finalEquity: equityCurve.length ? equityCurve[equityCurve.length - 1] : initialEquity,
    totalCosts,
    timeInMarket: n > 0 ? barsInMarket / n : 0,
  };
}

/** Total traded notional divided by average equity -- the turnover metric. */
export function turnoverOf(res: BacktestResult): number {
  const avgEquity = res.equity.length
    ? res.equity.reduce((a, b) => a + b, 0) / res.equity.length
    : res.initialEquity;
  const notional = res.trades.reduce(
    (a, t) => a + t.qty * (t.entryPrice + t.exitPrice),
    0,
  );
  return avgEquity > 0 ? notional / avgEquity : 0;
}
