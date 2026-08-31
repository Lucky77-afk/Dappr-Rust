/**
 * Correctness guards for the option layer and the Nifty straddle study.
 *
 * The pricing tests check against identities that must hold exactly (put-call
 * parity, intrinsic value at expiry) rather than against remembered numbers.
 * The cost tests pin down the parts of the Indian stack that are easy to get
 * wrong: STT is charged on the sell side only, on premium, EXCEPT on exercise
 * where it is charged on intrinsic.
 */

import { describe, expect, it } from 'vitest';
import {
  bs, impliedVol, normCdf, straddle, straddleApprox, straddleBreakeven,
} from '../src/options/blackscholes.js';
import {
  DEFAULT_INDIA_COSTS, NIFTY_SPEC, buyCost, expiryCost, roundTripCostFraction, sellCost,
} from '../src/options/indiacosts.js';
import {
  DEFAULT_STRADDLE_PARAMS as P, computeStraddleFeatures, runStraddleBacktest, straddleSignal,
} from '../src/options/straddle.js';
import { edgeStats } from '../src/options/validate.js';
import { loadCsv } from '../src/data.js';
import { join } from 'node:path';
import type { Bar } from '../src/types.js';

const DATA = join(process.cwd(), 'data', 'NIFTY_1w.csv');
const S = 25_000;
const T = 7 / 365;
const R = 0.065;

describe('black-scholes', () => {
  it('satisfies put-call parity', () => {
    const c = bs({ s: S, k: 24_800, t: T, iv: 0.14, r: R }, 'call').price;
    const p = bs({ s: S, k: 24_800, t: T, iv: 0.14, r: R }, 'put').price;
    expect(c - p).toBeCloseTo(S - 24_800 * Math.exp(-R * T), 6);
  });

  it('collapses to intrinsic value at expiry', () => {
    expect(bs({ s: S, k: 24_000, t: 0, iv: 0.14 }, 'call').price).toBeCloseTo(1000, 9);
    expect(bs({ s: S, k: 24_000, t: 0, iv: 0.14 }, 'put').price).toBeCloseTo(0, 9);
    expect(bs({ s: S, k: 26_000, t: 0, iv: 0.14 }, 'put').price).toBeCloseTo(1000, 9);
  });

  it('prices monotonically in volatility and in time', () => {
    const a = straddle({ s: S, k: S, t: T, iv: 0.10, r: R }).price;
    const b = straddle({ s: S, k: S, t: T, iv: 0.20, r: R }).price;
    const c = straddle({ s: S, k: S, t: 2 * T, iv: 0.10, r: R }).price;
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(a);
  });

  it('matches the 0.7979*S*iv*sqrt(t) approximation for a near-zero-rate ATM straddle', () => {
    const exact = straddle({ s: S, k: S, t: T, iv: 0.14, r: 0 }).price;
    expect(exact).toBeCloseTo(straddleApprox(S, 0.14, T), 0);
  });

  it('recovers implied volatility from a price', () => {
    const price = bs({ s: S, k: 25_500, t: T, iv: 0.173, r: R }, 'call').price;
    expect(impliedVol(price, { s: S, k: 25_500, t: T, r: R }, 'call')).toBeCloseTo(0.173, 5);
  });

  it('has an ATM straddle delta near zero and positive gamma and vega', () => {
    // With zero carry a spot-ATM straddle is exactly delta neutral.
    const flat = straddle({ s: S, k: S, t: T, iv: 0.14, r: 0 });
    expect(Math.abs(flat.delta)).toBeLessThan(0.01);

    // Under positive carry the forward sits above spot, so a STRIKE-at-spot
    // straddle is slightly long delta. Small, positive, and not a bug.
    const carried = straddle({ s: S, k: S, t: T, iv: 0.14, r: R });
    expect(carried.delta).toBeGreaterThan(0);
    expect(carried.delta).toBeLessThan(0.15);

    // Neutralising it means striking at the forward, not at spot.
    const fwd = straddle({ s: S, k: S * Math.exp(R * T), t: T, iv: 0.14, r: R });
    expect(Math.abs(fwd.delta)).toBeLessThan(0.01);

    expect(carried.gamma).toBeGreaterThan(0);
    expect(carried.vega).toBeGreaterThan(0);
    expect(carried.theta).toBeLessThan(0); // long premium always bleeds
  });

  it('reports a breakeven that scales with sqrt(time)', () => {
    const one = straddleBreakeven(S, 0.14, T, 0);
    const four = straddleBreakeven(S, 0.14, 4 * T, 0);
    expect(four / one).toBeCloseTo(2, 1);
  });

  it('normCdf is calibrated', () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 6);
    expect(normCdf(1.96)).toBeCloseTo(0.975, 4);
  });
});

describe('india cost model', () => {
  const qty = NIFTY_SPEC.lotSize;

  it('charges no STT on the buy side and STT on the sell side', () => {
    expect(buyCost([150, 150], qty).stt).toBe(0);
    expect(sellCost([150, 150], qty).stt).toBeCloseTo(300 * qty * DEFAULT_INDIA_COSTS.sttSellOnPremium, 9);
  });

  it('charges stamp duty on the buy side only', () => {
    expect(buyCost([150, 150], qty).stamp).toBeGreaterThan(0);
    expect(sellCost([150, 150], qty).stamp).toBe(0);
  });

  it('charges exercise STT on intrinsic, not premium, and nothing when worthless', () => {
    const worthless = expiryCost([0, 0], qty);
    expect(worthless.total).toBe(0);
    const itm = expiryCost([500, 0], qty);
    expect(itm.stt).toBeCloseTo(500 * qty * DEFAULT_INDIA_COSTS.sttExerciseOnIntrinsic, 9);
  });

  it('applies GST to brokerage and exchange fees but not to STT or stamp duty', () => {
    const c = sellCost([150, 150], qty);
    expect(c.gst).toBeCloseTo((c.brokerage + c.exchange + c.sebi) * DEFAULT_INDIA_COSTS.gst, 9);
  });

  it('makes flat brokerage a smaller percentage as size grows', () => {
    const small = roundTripCostFraction(300, 1 * NIFTY_SPEC.lotSize);
    const large = roundTripCostFraction(300, 50 * NIFTY_SPEC.lotSize);
    expect(large).toBeLessThan(small);
  });

  it('totals every component', () => {
    const c = buyCost([150, 150], qty);
    expect(c.total).toBeCloseTo(c.brokerage + c.stt + c.exchange + c.sebi + c.gst + c.stamp + c.slippage, 9);
  });
});

describe('straddle features and backtest', () => {
  const bars: Bar[] = loadCsv(DATA);

  it('loads a clean, split-repaired Nifty series', () => {
    expect(bars.length).toBeGreaterThan(800);
    // A 1:10 split left unrepaired shows up as a >50% weekly move.
    for (let i = 1; i < bars.length; i++) {
      expect(Math.abs(bars[i].close / bars[i - 1].close - 1)).toBeLessThan(0.5);
    }
  });

  it('computes no feature at bar i from data after bar i', () => {
    const cut = 600;
    const full = computeStraddleFeatures(bars, P);
    const trunc = computeStraddleFeatures(bars.slice(0, cut + 1), P);
    for (const key of ['rv', 'rvPercentile', 'iv', 'premiumFrac', 'breakeven'] as const) {
      const a = full[key][cut];
      const b = trunc[key][cut];
      if (Number.isFinite(a) || Number.isFinite(b)) expect(b).toBeCloseTo(a, 10);
    }
  });

  it('keeps the forward-looking fields out of the entry decision', () => {
    const f = computeStraddleFeatures(bars, P);
    const tampered = { ...f, forwardMove: f.forwardMove.map(() => 99), rentRatio: f.rentRatio.map(() => 99) };
    for (let i = 200; i < 700; i += 37) {
      expect(straddleSignal(tampered, i, P)).toBe(straddleSignal(f, i, P));
    }
  });

  it('only enters inside the gated volatility regime', () => {
    const f = computeStraddleFeatures(bars, P);
    const res = runStraddleBacktest(f, P);
    expect(res.trades.length).toBeGreaterThan(20);
    for (const t of res.trades) {
      expect(f.rvPercentile[t.entryIndex]).toBeLessThanOrEqual(P.maxVolPercentile + 1e-12);
    }
  });

  it('reconciles trade P&L with the equity curve', () => {
    const res = runStraddleBacktest(computeStraddleFeatures(bars, P), P);
    const summed = res.trades.reduce((a, t) => a + t.pnl, 0);
    expect(res.finalEquity - res.initialEquity).toBeCloseTo(summed, 4);
  });

  it('never buys a fractional lot', () => {
    const res = runStraddleBacktest(computeStraddleFeatures(bars, P), P);
    for (const t of res.trades) {
      expect(Number.isInteger(t.lots)).toBe(true);
      expect(t.lots).toBeGreaterThanOrEqual(1);
      expect(t.qty).toBe(t.lots * NIFTY_SPEC.lotSize);
    }
  });

  it('settles a held-to-expiry straddle at exactly its intrinsic value', () => {
    const res = runStraddleBacktest(computeStraddleFeatures(bars, P), P);
    for (const t of res.trades.filter((x) => x.exitReason === 'expiry')) {
      expect(t.settlement).toBeCloseTo(Math.abs(t.spotExit - t.spotEntry), 6);
    }
  });

  it('loses money when the regime gate is removed', () => {
    const all = runStraddleBacktest(
      computeStraddleFeatures(bars, { ...P, ignoreRegime: true }),
      { ...P, ignoreRegime: true },
    );
    const gated = runStraddleBacktest(computeStraddleFeatures(bars, P), P);
    expect(edgeStats(all.trades).avgReturn).toBeLessThan(0);
    expect(edgeStats(gated.trades).avgReturn).toBeGreaterThan(0);
  });

  it('gets worse as the assumed implied volatility rises', () => {
    const cheap = { ...P, ivMultiple: 1.0 };
    const dear = { ...P, ivMultiple: 1.8 };
    const a = edgeStats(runStraddleBacktest(computeStraddleFeatures(bars, cheap), cheap).trades).avgReturn;
    const b = edgeStats(runStraddleBacktest(computeStraddleFeatures(bars, dear), dear).trades).avgReturn;
    expect(a).toBeGreaterThan(b);
  });
});
