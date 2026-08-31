/**
 * Guards on the claims the research report makes about the engine.
 *
 * The interesting tests are not "does the maths run" but "can the backtester
 * see the future" -- a look-ahead bug silently turns a NO-GO into a GO, and it
 * is the single most common way a crypto backtest lies.
 *
 * Run: npx vitest run research/alpha-lab/tests
 */

import { describe, expect, it } from 'vitest';
import {
  atr, makeRng, quantile, rollingOLS, rollingPercentileRank,
  rollingSum, rollingZScore, stdev,
} from '../src/stats.js';
import { computeFeatures, DEFAULT_PARAMS, evaluateSignal, logReturns, betaInstabilityPercentile } from '../src/features.js';
import { runBacktest } from '../src/backtest.js';
import { annualisedSharpe, computeMetrics, maxDrawdown, invNormCdf } from '../src/metrics.js';
import { dropPartialLastBar } from '../src/data.js';
import type { AlignedSeries, Bar } from '../src/types.js';

// --- fixtures ---------------------------------------------------------------

function synthSeries(n: number, seed = 3): AlignedSeries {
  const rng = makeRng(seed);
  const dates: string[] = [];
  const asset: Bar[] = [];
  const factor: Bar[] = [];
  let pa = 100;
  let pf = 30000;
  const base = Date.UTC(2020, 0, 1);
  for (let i = 0; i < n; i++) {
    dates.push(new Date(base + i * 86400000).toISOString().slice(0, 10));
    const rf = (rng() - 0.5) * 0.05;
    const ra = 1.3 * rf + (rng() - 0.5) * 0.04;
    pf *= 1 + rf;
    pa *= 1 + ra;
    const mk = (p: number, v: number): Bar => ({
      date: dates[i], open: p * 0.999, high: p * 1.02, low: p * 0.98, close: p, volume: v,
    });
    asset.push(mk(pa, 1e6 * (0.5 + rng())));
    factor.push(mk(pf, 1e4 * (0.5 + rng())));
  }
  return { dates, asset, factor };
}

// --- stats ------------------------------------------------------------------

describe('stats', () => {
  it('rollingOLS recovers a known slope and intercept exactly', () => {
    const x = Array.from({ length: 50 }, (_, i) => i / 10);
    const y = x.map((v) => 3 * v + 7);
    const { slope, intercept, r2 } = rollingOLS(y, x, 20);
    expect(slope[49]).toBeCloseTo(3, 9);
    expect(intercept[49]).toBeCloseTo(7, 9);
    expect(r2[49]).toBeCloseTo(1, 9);
  });

  it('rollingOLS leaves the warm-up region undefined', () => {
    const { slope } = rollingOLS([1, 2, 3, 4, 5], [1, 2, 3, 4, 5], 3);
    expect(slope.slice(0, 2).every(Number.isNaN)).toBe(true);
    expect(Number.isFinite(slope[2])).toBe(true);
  });

  it('rollingZScore standardises to zero mean over its own window', () => {
    const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const z = rollingZScore(xs, 5);
    // Last value of a linear ramp sits at the top of its window.
    expect(z[9]).toBeCloseTo(2 / stdev([6, 7, 8, 9, 10]), 9);
  });

  it('rollingSum and rollingPercentileRank respect the window', () => {
    expect(rollingSum([1, 2, 3, 4], 2)[3]).toBe(7);
    const pr = rollingPercentileRank([5, 4, 3, 2, 1], 5);
    expect(pr[4]).toBeCloseTo(0.2, 9); // the minimum ranks lowest
  });

  it('quantile interpolates linearly', () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBeCloseTo(2.5, 9);
    expect(quantile([1, 2, 3, 4], 0)).toBe(1);
  });

  it('atr is positive and starts after its window', () => {
    const n = 40;
    const h = Array.from({ length: n }, (_, i) => 100 + i + 1);
    const l = Array.from({ length: n }, (_, i) => 100 + i - 1);
    const c = Array.from({ length: n }, (_, i) => 100 + i);
    const a = atr(h, l, c, 14);
    expect(Number.isNaN(a[13])).toBe(true);
    expect(a[39]).toBeGreaterThan(0);
  });

  it('makeRng is deterministic for a given seed', () => {
    const a = Array.from({ length: 5 }, makeRng(11));
    const b = Array.from({ length: 5 }, makeRng(11));
    expect(a).toEqual(b);
  });

  it('invNormCdf inverts the standard normal at known points', () => {
    expect(invNormCdf(0.5)).toBeCloseTo(0, 6);
    expect(invNormCdf(0.975)).toBeCloseTo(1.959964, 4);
  });
});

// --- look-ahead safety ------------------------------------------------------

describe('look-ahead safety', () => {
  const series = synthSeries(500);

  it('a feature at bar i is unchanged when every future bar is deleted', () => {
    const full = computeFeatures(series, DEFAULT_PARAMS);
    const cut = 400;
    const truncated = computeFeatures(
      {
        dates: series.dates.slice(0, cut + 1),
        asset: series.asset.slice(0, cut + 1),
        factor: series.factor.slice(0, cut + 1),
      },
      DEFAULT_PARAMS,
    );
    for (const key of ['beta', 'resid', 'rss', 'par', 'atr', 'realizedVol'] as const) {
      const a = full[key][cut];
      const b = truncated[key][cut];
      if (Number.isFinite(a) || Number.isFinite(b)) {
        expect(b).toBeCloseTo(a, 10);
      }
    }
  });

  it('mutating a future bar cannot change today\'s signal', () => {
    const cut = 300;
    const tampered: AlignedSeries = {
      dates: series.dates,
      asset: series.asset.map((b, i) => (i > cut ? { ...b, close: b.close * 5, volume: b.volume * 9 } : b)),
      factor: series.factor,
    };
    const f1 = computeFeatures(series, DEFAULT_PARAMS);
    const f2 = computeFeatures(tampered, DEFAULT_PARAMS);
    const s1 = evaluateSignal(f1, cut, DEFAULT_PARAMS, betaInstabilityPercentile(f1));
    const s2 = evaluateSignal(f2, cut, DEFAULT_PARAMS, betaInstabilityPercentile(f2));
    expect(s2.direction).toBe(s1.direction);
    expect(s2.mode).toBe(s1.mode);
  });

  it('entries never fill before the bar after the signal', () => {
    const f = computeFeatures(series, DEFAULT_PARAMS);
    const res = runBacktest(f, DEFAULT_PARAMS);
    const inst = betaInstabilityPercentile(f);
    for (const t of res.trades) {
      const prior = evaluateSignal(f, t.entryIndex - 1, DEFAULT_PARAMS, inst);
      // The bar BEFORE the entry must have produced the signal that opened it.
      expect(prior.direction).toBe(t.direction);
    }
  });
});

// --- backtest accounting ----------------------------------------------------

describe('backtest accounting', () => {
  const series = synthSeries(600, 9);
  const f = computeFeatures(series, DEFAULT_PARAMS);

  it('charges more as costs rise and never fewer costs on more trades', () => {
    const cheap = runBacktest(f, DEFAULT_PARAMS, { costs: { feeBps: 0, slippageBps: 0, fundingBpsPerYear: 0 } });
    const dear = runBacktest(f, DEFAULT_PARAMS, { costs: { feeBps: 50, slippageBps: 50, fundingBpsPerYear: 5000 } });
    expect(cheap.totalCosts).toBe(0);
    expect(dear.totalCosts).toBeGreaterThan(0);
    expect(dear.finalEquity).toBeLessThan(cheap.finalEquity);
  });

  it('leaves no position open at the end of the run', () => {
    const res = runBacktest(f, DEFAULT_PARAMS);
    expect(res.exposure[res.exposure.length - 1]).toBe(0);
  });

  it('respects the maximum holding period', () => {
    const res = runBacktest(f, DEFAULT_PARAMS);
    for (const t of res.trades) {
      expect(t.barsHeld).toBeLessThanOrEqual(DEFAULT_PARAMS.maxHoldBars);
    }
  });

  it('never exceeds the leverage cap on entry notional', () => {
    const res = runBacktest(f, DEFAULT_PARAMS, { initialEquity: 10_000 });
    for (const t of res.trades) {
      const notional = t.qty * t.entryPrice;
      expect(notional).toBeLessThanOrEqual(10_000 * DEFAULT_PARAMS.maxLeverage * 1.0001);
    }
  });

  it('produces no trades when the entry threshold is unreachable', () => {
    const res = runBacktest(f, { ...DEFAULT_PARAMS, rssEntry: 99 });
    expect(res.trades.length).toBe(0);
    expect(res.finalEquity).toBeCloseTo(res.initialEquity, 6);
  });

  it('takes no short trades when shorts are disabled', () => {
    const res = runBacktest(f, { ...DEFAULT_PARAMS, allowShorts: false });
    expect(res.trades.every((t) => t.direction === 1)).toBe(true);
  });

  it('trade P&L reconciles with the equity curve', () => {
    const res = runBacktest(f, DEFAULT_PARAMS);
    const summed = res.trades.reduce((a, t) => a + t.pnl, 0);
    expect(res.finalEquity - res.initialEquity).toBeCloseTo(summed, 6);
  });
});

// --- signal logic -----------------------------------------------------------

describe('signal logic', () => {
  const f = computeFeatures(synthSeries(400, 5), DEFAULT_PARAMS);
  const inst = betaInstabilityPercentile(f);

  it('is flat inside the participation dead zone', () => {
    const stub = { ...f, rss: f.rss.slice(), par: f.par.slice() };
    stub.rss[300] = 2;
    stub.par[300] = 0; // between parLow (-0.25) and parHigh (0.5)
    expect(evaluateSignal(stub, 300, DEFAULT_PARAMS, inst).direction).toBe(0);
  });

  it('follows RSS on heavy participation and fades it on light', () => {
    const stub = { ...f, rss: f.rss.slice(), par: f.par.slice(), volPercentile: f.volPercentile.slice() };
    stub.volPercentile[300] = 0.5;
    stub.rss[300] = 2;
    stub.par[300] = 2;
    const cont = evaluateSignal(stub, 300, DEFAULT_PARAMS, inst);
    expect(cont).toMatchObject({ direction: 1, mode: 'continuation' });

    stub.par[300] = -2;
    const rev = evaluateSignal(stub, 300, DEFAULT_PARAMS, inst);
    expect(rev).toMatchObject({ direction: -1, mode: 'reversion' });
  });

  it('stands aside in an extreme volatility regime', () => {
    const stub = { ...f, rss: f.rss.slice(), par: f.par.slice(), volPercentile: f.volPercentile.slice() };
    stub.rss[300] = 3;
    stub.par[300] = 3;
    stub.volPercentile[300] = 0.99;
    expect(evaluateSignal(stub, 300, DEFAULT_PARAMS, inst).block).toBe('vol-regime');
  });

  it('collapses the residual to the raw return when useResidual is off', () => {
    const s = synthSeries(300, 21);
    const raw = computeFeatures(s, { ...DEFAULT_PARAMS, useResidual: false });
    const rets = logReturns(s.asset.map((b) => b.close));
    expect(raw.resid[250]).toBeCloseTo(rets[250], 12);
  });
});

// --- metrics ----------------------------------------------------------------

describe('metrics', () => {
  it('maxDrawdown finds the deepest peak-to-trough', () => {
    const dd = maxDrawdown([100, 120, 60, 80, 200]);
    expect(dd.depth).toBeCloseTo(-0.5, 9);
  });

  it('Sharpe is zero for a flat curve and positive for a rising one', () => {
    expect(annualisedSharpe([0, 0, 0, 0])).toBe(0);
    expect(annualisedSharpe([0.01, 0.012, 0.009, 0.011])).toBeGreaterThan(0);
  });

  it('reports win rate and profit factor consistently', () => {
    const f = computeFeatures(synthSeries(500, 13), DEFAULT_PARAMS);
    const m = computeMetrics(runBacktest(f, DEFAULT_PARAMS));
    expect(m.winRate).toBeGreaterThanOrEqual(0);
    expect(m.winRate).toBeLessThanOrEqual(1);
    if (m.trades > 0) expect(m.profitFactor).toBeGreaterThanOrEqual(0);
  });
});

// --- data hygiene -----------------------------------------------------------

describe('data hygiene', () => {
  it('drops a final bar whose volume is a fraction of the recent median', () => {
    const bars: Bar[] = Array.from({ length: 30 }, (_, i) => ({
      date: `2024-01-${String(i + 1).padStart(2, '0')}`,
      open: 100, high: 101, low: 99, close: 100, volume: 1_000_000,
    }));
    bars[29].volume = 1000; // still-forming session
    expect(dropPartialLastBar(bars).length).toBe(29);
  });

  it('keeps a complete final bar', () => {
    const bars: Bar[] = Array.from({ length: 30 }, (_, i) => ({
      date: `2024-01-${String(i + 1).padStart(2, '0')}`,
      open: 100, high: 101, low: 99, close: 100, volume: 1_000_000,
    }));
    expect(dropPartialLastBar(bars).length).toBe(30);
  });
});
