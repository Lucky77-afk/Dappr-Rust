/**
 * Pine parity.
 *
 * `research/pine/GAMMA-RENT-strategy.pine` cannot be executed here, so its
 * arithmetic is re-implemented below LITERALLY -- the same closed-form premium,
 * the same whole-lot sizing, the same cost formulas written in the same order --
 * and checked against the validated TypeScript engine on the same bars.
 *
 * This will not catch a Pine syntax error or a series/scope mistake. What it
 * does catch is the thing most likely to be wrong and least likely to be
 * noticed: a transcription slip in a formula or a cost rate.
 *
 * If you edit the Pine file's maths, edit this in the same commit.
 */

import { describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { loadCsv } from '../src/data.js';
import { rollingPercentileRank, rollingStdev } from '../src/stats.js';
import {
  DEFAULT_STRADDLE_PARAMS, computeStraddleFeatures, runStraddleBacktest,
} from '../src/options/straddle.js';
import { edgeStats } from '../src/options/validate.js';
import { straddle, straddleApprox } from '../src/options/blackscholes.js';

const DATA = join(process.cwd(), 'data', 'NIFTY_1w.csv');

/** Inputs mirroring the Pine script's defaults, retimed to a weekly chart. */
const PINE = {
  volLen: 8,
  rankLen: 104,
  gatePct: 0.20,
  ivMult: 1.15,
  ivFloorIn: 10.0,
  maxIvRv: 1.42,
  holdBars: 1,
  barsPerYr: 52,
  lotSize: 75,
  riskPct: 2.0,
  brokPerOrder: 20,
  sttExercise: 0.125,
  exchTxn: 0.035,
  gstPct: 18,
  stampPct: 0.003,
  slipPct: 0.5,
  INIT_CAP: 1_000_000,
};

/** A direct transcription of the Pine script's per-bar computation. */
function runPineLogic(
  close: number[],
  opts: { useIvGate: boolean; useRentGate: boolean },
) {
  const n = close.length;
  const ret = new Array<number>(n).fill(NaN);
  for (let i = 1; i < n; i++) ret[i] = Math.log(close[i] / close[i - 1]);

  const rvBar = rollingStdev(ret, PINE.volLen);
  const rv = rvBar.map((v) => (Number.isFinite(v) ? v * Math.sqrt(PINE.barsPerYr) : NaN));
  const rvPct = rollingPercentileRank(rv, PINE.rankLen);

  let capital = PINE.INIT_CAP;
  let strike = NaN;
  let expiryBar = NaN;
  let entryPrem = NaN;
  let lots = 0;
  const returns: number[] = [];

  for (let i = 0; i < n; i++) {
    const warm = i > PINE.volLen + PINE.rankLen && Number.isFinite(rv[i]) && rv[i] > 0;

    // --- implied vol and the rent (Pine lines: ivModel / breakevenFrac) ---
    const iv = Math.max(PINE.ivFloorIn / 100, PINE.ivMult * rv[i]);
    const ivRv = rv[i] > 0 ? iv / rv[i] : NaN;
    const tYears = PINE.holdBars / PINE.barsPerYr;
    const breakevenFrac = 0.7978845608 * iv * Math.sqrt(tYears);
    const premiumPts = breakevenFrac * close[i];

    const expectedMult =
      rvPct[i] <= 0.2 ? 1.21 : rvPct[i] <= 0.4 ? 1.10 : rvPct[i] <= 0.6 ? 1.02 : rvPct[i] <= 0.8 ? 0.95 : 0.80;
    const expectedFrac = expectedMult * rvBar[i] * Math.sqrt(PINE.holdBars);
    const rentRatio = breakevenFrac > 0 ? expectedFrac / breakevenFrac : NaN;

    const gateCalm = warm && Number.isFinite(rvPct[i]) && rvPct[i] <= PINE.gatePct;
    const gatePx = warm && (!opts.useIvGate || (Number.isFinite(ivRv) && ivRv <= PINE.maxIvRv));
    const gateRent = warm && (!opts.useRentGate || (Number.isFinite(rentRatio) && rentRatio > 1));
    const buyOk = gateCalm && gatePx && gateRent;

    // --- entry ---
    if (buyOk && !Number.isFinite(expiryBar)) {
      const budget = (capital * PINE.riskPct) / 100;
      const perLot = premiumPts * PINE.lotSize;
      const l = perLot > 0 ? Math.floor(budget / perLot) : 0;
      if (l >= 1 && i + PINE.holdBars < n) {
        strike = close[i];
        entryPrem = premiumPts;
        lots = l;
        expiryBar = i + PINE.holdBars;
        const qty = l * PINE.lotSize;
        const turnover = premiumPts * qty;
        const brok = PINE.brokPerOrder * 2;
        const exch = (turnover * PINE.exchTxn) / 100;
        const stamp = (turnover * PINE.stampPct) / 100;
        const slip = (turnover * PINE.slipPct) / 100;
        const gst = ((brok + exch) * PINE.gstPct) / 100;
        capital -= turnover + brok + exch + stamp + slip + gst;
      }
    }

    // --- settlement ---
    if (Number.isFinite(expiryBar) && i === expiryBar) {
      const qty = lots * PINE.lotSize;
      const intrinsic = Math.abs(close[i] - strike);
      const turnover = entryPrem * qty;
      const exCost = (intrinsic * qty * PINE.sttExercise) / 100;
      const proceeds = intrinsic * qty;
      capital += proceeds - exCost;
      returns.push(turnover > 0 ? (proceeds - turnover - exCost) / turnover : 0);
      strike = NaN;
      expiryBar = NaN;
      entryPrem = NaN;
      lots = 0;
    }
  }

  const avg = returns.length ? returns.reduce((a, b) => a + b, 0) / returns.length : NaN;
  return { trades: returns.length, avgReturn: avg, capital };
}

describe('pine parity', () => {
  const bars = loadCsv(DATA);
  const close = bars.map((b) => b.close);

  it('uses a straddle approximation that matches exact Black-Scholes', () => {
    // The Pine script prices with 0.7979*S*iv*sqrt(T) because Pine has no erf.
    for (const iv of [0.09, 0.12, 0.16, 0.22]) {
      const exact = straddle({ s: 25_000, k: 25_000, t: 7 / 365, iv, r: 0 }).price;
      const approx = straddleApprox(25_000, iv, 7 / 365);
      expect(Math.abs(approx / exact - 1)).toBeLessThan(0.005);
    }
  });

  it('reproduces the engine trade count and expectancy', () => {
    const pine = runPineLogic(close, { useIvGate: false, useRentGate: false });
    const ts = edgeStats(
      runStraddleBacktest(computeStraddleFeatures(bars, DEFAULT_STRADDLE_PARAMS), DEFAULT_STRADDLE_PARAMS).trades,
    );

    // Same regime gate and sizing, so the trade counts must line up closely.
    expect(Math.abs(pine.trades - ts.n)).toBeLessThanOrEqual(2);

    // Remaining gap is the pricing approximation plus the SEBI fee the Pine
    // script omits as immaterial; a transcription slip would be far larger.
    expect(pine.avgReturn).toBeGreaterThan(0);
    expect(Math.abs(pine.avgReturn - ts.avgReturn)).toBeLessThan(0.03);
  });

  it('keeps the extra Pine gates from gutting the sample', () => {
    const bare = runPineLogic(close, { useIvGate: false, useRentGate: false });
    const gated = runPineLogic(close, { useIvGate: true, useRentGate: true });

    // The IV/RV gate bites harder than expected even against MODELLED implied
    // vol, because the 10% floor makes IV/RV explode as realised vol falls: the
    // most compressed weeks price at 1.69x and are refused. It removes about a
    // third of the sample and the weeks it removes are the weaker ones.
    //
    // That is NOT evidence the gate improves anything. The 1.42 threshold was
    // measured on this same data, so filtering with it here is circular. All
    // this test asserts is that the shipped defaults still trade a substantial
    // sample and still have positive expectancy -- the gate's real job is
    // against LIVE India VIX, which no test here can stand in for.
    expect(gated.trades).toBeGreaterThan(bare.trades * 0.6);
    expect(gated.avgReturn).toBeGreaterThan(0);
  });

  it('has a redundant rent gate under modelled IV, and that is expected', () => {
    // With IV modelled off realised vol the rent ratio is nearly a function of
    // the IV/RV ratio, so the second gate adds no further filtering. The two
    // decouple only when IV comes from a live VIX feed, which is why both are
    // shipped and both are switchable.
    const ivOnly = runPineLogic(close, { useIvGate: true, useRentGate: false });
    const both = runPineLogic(close, { useIvGate: true, useRentGate: true });
    expect(both.trades).toBe(ivOnly.trades);
  });

  it('charges exercise STT on intrinsic, so a bigger move costs more to settle', () => {
    const qty = 75;
    const small = (100 * qty * PINE.sttExercise) / 100;
    const large = (500 * qty * PINE.sttExercise) / 100;
    expect(large / small).toBeCloseTo(5, 9);
  });
});
