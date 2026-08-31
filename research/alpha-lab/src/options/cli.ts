/**
 * Gamma Rent -- Nifty option-buying study runner.
 *
 *   npx tsx src/options/cli.ts [--data FILE] [--out DIR] [--quick]
 *
 * Writes out/nifty-results.json and out/nifty-report.html.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { auditData, loadCsv } from '../data.js';
import {
  DEFAULT_STRADDLE_PARAMS, WEEKS_PER_YEAR, computeStraddleFeatures,
  moveDistribution, runStraddleBacktest, type StraddleParams,
} from './straddle.js';
import { DEFAULT_INDIA_COSTS, NIFTY_SPEC, roundTripCostFraction } from './indiacosts.js';
import { straddle } from './blackscholes.js';
import {
  bucketByVolRegime, edgeStats, randomEntryNull, tradeBootstrap, walkForwardStraddle,
} from './validate.js';
import { renderNiftyReport, renderNiftyStandalone } from './report.js';
import type { Bar } from '../types.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (n: string, d?: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const QUICK = process.argv.includes('--quick');
const OUT_DIR = arg('out', join(HERE, '..', '..', 'out'))!;
const log = (m: string) => process.stdout.write(`${m}\n`);

/** Frozen a-priori configuration. Nothing below re-tunes these. */
const HEADLINE: StraddleParams = { ...DEFAULT_STRADDLE_PARAMS };

/** The realistic India VIX floor, used for the adverse-case gate. */
const REALISTIC_IV_FLOOR = 0.12;

function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const t0 = Date.now();

  log('[1/7] Loading Nifty weekly series...');
  const dataFile = arg('data', join(HERE, '..', '..', 'data', 'NIFTY_1w.csv'))!;
  const bars: Bar[] = loadCsv(dataFile);
  const audit = auditData({ dates: bars.map((b) => b.date), asset: bars, factor: bars });
  const f = computeStraddleFeatures(bars, HEADLINE);
  const dist = moveDistribution(f);
  log(`      ${bars.length} weekly bars, ${audit.start} -> ${audit.end}`);
  log(`      annualised vol ${(dist.sd * Math.sqrt(WEEKS_PER_YEAR) * 100).toFixed(1)}% | median |week| ${(dist.median * 100).toFixed(2)}%`);

  // ---------------------------------------------------------------- economics
  log('[2/7] Straddle economics...');
  const spot = 25000;
  const t = 7 / 365;
  const ivGrid = [0.09, 0.10, 0.11, 0.12, 0.14, 0.16, 0.20];
  const breakevenTable = ivGrid.map((iv) => {
    const prem = straddle({ s: spot, k: spot, t, iv, r: HEADLINE.rate }).price;
    return {
      iv,
      premiumPoints: prem,
      breakevenPct: prem / spot,
      // How often does a Nifty week actually clear that bar, unconditionally?
      historicalHitRate:
        f.ret.filter(Number.isFinite).filter((r) => Math.abs(r) > prem / spot).length /
        f.ret.filter(Number.isFinite).length,
    };
  });
  for (const b of breakevenTable) {
    log(`      IV ${(b.iv * 100).toFixed(0)}% -> premium ${b.premiumPoints.toFixed(0)}pts, breakeven ${(b.breakevenPct * 100).toFixed(2)}%, cleared ${(b.historicalHitRate * 100).toFixed(0)}% of weeks`);
  }
  const costByLots = [1, 5, 20, 50].map((lots) => {
    const prem = straddle({ s: spot, k: spot, t, iv: 0.13, r: HEADLINE.rate }).price;
    return {
      lots,
      costFrac: roundTripCostFraction(prem, lots * NIFTY_SPEC.lotSize,
        { heldToExpiry: true, intrinsicAtExpiry: spot * 0.013 }),
    };
  });

  // ---------------------------------------------------------------- mechanism
  log('[3/7] Rent ratio by volatility regime...');
  const buckets = bucketByVolRegime(bars, HEADLINE);
  for (const b of buckets) {
    log(`      pct ${b.lo.toFixed(1)}-${b.hi.toFixed(1)}  n=${String(b.n).padStart(3)}  rent ratio ${b.rentRatio.toFixed(3)}  paid rent ${(b.paidRent * 100).toFixed(0)}%  IV/RV ${b.avgIvRv.toFixed(2)}`);
  }

  // ---------------------------------------------------------------- variants
  log('[4/7] Regime gate and ablations...');
  const runVariant = (o: Partial<StraddleParams>) => {
    const p = { ...HEADLINE, ...o };
    const r = runStraddleBacktest(computeStraddleFeatures(bars, p), p);
    return { params: p, result: r, stats: edgeStats(r.trades) };
  };
  const base = runVariant({});
  const variants = [
    { name: 'Compressed only (pct <= 0.20)', note: 'the strategy', v: base },
    { name: 'Every week, no gate', note: 'the control: buy premium unconditionally', v: runVariant({ ignoreRegime: true }) },
    { name: 'High-volatility weeks only', note: 'the gate inverted', v: runVariant({ invertRegime: true }) },
  ].map((x) => ({ name: x.name, note: x.note, ...x.v.stats }));
  for (const v of variants) {
    log(`      ${v.name.padEnd(32)} n=${String(v.n).padStart(3)} avg ${(v.avgReturn * 100).toFixed(1).padStart(6)}% t=${v.tStat.toFixed(2).padStart(5)}`);
  }

  // ---------------------------------------------------------------- sensitivity
  log('[5/7] Sensitivity...');
  const ivMultipleCurve = [1.0, 1.1, 1.15, 1.2, 1.3, 1.4, 1.5, 1.6, 1.8].map((m) => {
    const s = runVariant({ ivMultiple: m }).stats;
    return { ivMultiple: m, avgReturn: s.avgReturn, tStat: s.tStat, n: s.n };
  });
  const ivFloorCurve = [0.0, 0.08, 0.10, 0.11, 0.12, 0.13, 0.14, 0.16].map((fl) => {
    const s = runVariant({ ivFloor: fl }).stats;
    return { ivFloor: fl, avgReturn: s.avgReturn, tStat: s.tStat, n: s.n };
  });
  const gateCurve = [0.10, 0.15, 0.20, 0.25, 0.30, 0.40, 0.50, 0.75, 1.0].map((q) => {
    const s = runVariant({ maxVolPercentile: q }).stats;
    return { gate: q, avgReturn: s.avgReturn, tStat: s.tStat, n: s.n };
  });
  const volWindowCurve = [4, 6, 8, 12, 16, 26].map((w) => {
    const s = runVariant({ volWindow: w }).stats;
    return { volWindow: w, avgReturn: s.avgReturn, tStat: s.tStat, n: s.n };
  });
  const costCurve = [0, 0.005, 0.01, 0.02, 0.03, 0.05].map((sl) => {
    const r = runStraddleBacktest(f, HEADLINE, { costs: { ...DEFAULT_INDIA_COSTS, slippageFrac: sl } });
    const s = edgeStats(r.trades);
    return { slippageFrac: sl, avgReturn: s.avgReturn, tStat: s.tStat };
  });

  // Interpolate where the IV-multiple curve crosses zero: the breakeven price.
  let breakevenIvMultiple = NaN;
  for (let i = 1; i < ivMultipleCurve.length; i++) {
    const a = ivMultipleCurve[i - 1];
    const b = ivMultipleCurve[i];
    if (a.avgReturn > 0 && b.avgReturn <= 0) {
      breakevenIvMultiple =
        a.ivMultiple + ((b.ivMultiple - a.ivMultiple) * a.avgReturn) / (a.avgReturn - b.avgReturn);
      break;
    }
  }
  let breakevenIvFloor = NaN;
  for (let i = 1; i < ivFloorCurve.length; i++) {
    const a = ivFloorCurve[i - 1];
    const b = ivFloorCurve[i];
    if (a.avgReturn > 0 && b.avgReturn <= 0) {
      breakevenIvFloor =
        a.ivFloor + ((b.ivFloor - a.ivFloor) * a.avgReturn) / (a.avgReturn - b.avgReturn);
      break;
    }
  }
  log(`      breakeven IV multiple ${breakevenIvMultiple.toFixed(2)}x trailing RV | breakeven IV floor ${(breakevenIvFloor * 100).toFixed(1)}%`);

  const adverse = runVariant({ ivFloor: REALISTIC_IV_FLOOR }).stats;
  log(`      at a ${(REALISTIC_IV_FLOOR * 100).toFixed(0)}% IV floor: avg ${(adverse.avgReturn * 100).toFixed(1)}% (t=${adverse.tStat.toFixed(2)})`);

  // ---------------------------------------------------------------- validation
  log('[6/7] Walk-forward (two arms)...');
  const grid: StraddleParams[] = [];
  for (const w of [4, 8, 12, 16]) {
    for (const q of [0.15, 0.2, 0.3, 0.4]) grid.push({ ...HEADLINE, volWindow: w, maxVolPercentile: q });
  }
  const proto = { trainBars: 260, testBars: 52, warmupBars: 120 };
  const wfAdaptive = walkForwardStraddle(bars, grid, proto);
  const wfFrozen = walkForwardStraddle(bars, [HEADLINE], proto);
  log(`      adaptive (${grid.length} configs): OOS avg ${(wfAdaptive.stats.avgReturn * 100).toFixed(1)}% over ${wfAdaptive.stats.n} trades, ${wfAdaptive.foldsPositive}/${wfAdaptive.folds.length} folds +`);
  log(`      frozen  (1 config):  OOS avg ${(wfFrozen.stats.avgReturn * 100).toFixed(1)}% over ${wfFrozen.stats.n} trades, ${wfFrozen.foldsPositive}/${wfFrozen.folds.length} folds +`);

  log('[7/7] Null model and bootstrap...');
  const nullRuns = QUICK ? 300 : 2000;
  const nullTest = randomEntryNull(bars, HEADLINE, base.stats.avgReturn, nullRuns);
  log(`      random-entry null: mean ${(nullTest.nullMean * 100).toFixed(1)}% +/- ${(nullTest.nullStd * 100).toFixed(1)}% | observed ${(base.stats.avgReturn * 100).toFixed(1)}% | p=${nullTest.pValue.toFixed(4)}`);
  const mc = tradeBootstrap(wfFrozen.oosTrades.length > 20 ? wfFrozen.oosTrades : base.result.trades,
    HEADLINE.riskPerTrade, QUICK ? 1000 : 5000);
  log(`      bootstrap: median ${(mc.medianReturn * 100).toFixed(1)}%, P(loss) ${(mc.probOfLoss * 100).toFixed(0)}%, P(DD>30%) ${(mc.probRuin30 * 100).toFixed(1)}%`);

  // ---------------------------------------------------------------- verdict
  const verdict = decideVerdict({
    avgReturn: base.stats.avgReturn,
    tStat: base.stats.tStat,
    gateFlipsSign: variants[1].avgReturn < 0 && base.stats.avgReturn > 0,
    monotonic: isMonotonicDecreasing(buckets.map((b) => b.rentRatio)),
    oosAvg: wfFrozen.stats.avgReturn,
    foldsPositive: wfFrozen.foldsPositive,
    folds: wfFrozen.folds.length,
    pValue: nullTest.pValue,
    breakevenIvMultiple,
    survivesRealisticFloor: adverse.avgReturn > 0,
    costSurvives: (costCurve.find((c) => c.slippageFrac === 0.02)?.avgReturn ?? -1) > 0,
  });
  log(`\n=== VERDICT: ${verdict.verdict} (${verdict.passed}/${verdict.total}) ===`);
  for (const g of verdict.reasons) log(`  ${g.pass ? 'PASS' : 'FAIL'}  ${g.gate}: ${g.detail}`);

  const results = {
    generatedAt: new Date().toISOString(),
    runtimeMs: Date.now() - t0,
    dataFile,
    audit,
    params: HEADLINE,
    costModel: DEFAULT_INDIA_COSTS,
    spec: NIFTY_SPEC,
    realisticIvFloor: REALISTIC_IV_FLOOR,
    distribution: dist,
    breakevenTable,
    costByLots,
    buckets,
    variants,
    sensitivity: { ivMultipleCurve, ivFloorCurve, gateCurve, volWindowCurve, costCurve },
    breakevenIvMultiple,
    breakevenIvFloor,
    adverse,
    base: {
      stats: base.stats,
      equity: base.result.equity.filter((_, i) => i % 2 === 0),
      dates: base.result.dates.filter((_, i) => i % 2 === 0),
      trades: base.result.trades.map((t2) => ({
        entryDate: t2.entryDate, move: t2.move, breakeven: t2.breakeven,
        iv: t2.iv, rv: t2.rv, returnOnPremium: t2.returnOnPremium,
      })),
    },
    walkForward: {
      adaptive: { stats: wfAdaptive.stats, folds: wfAdaptive.folds.length,
        foldsPositive: wfAdaptive.foldsPositive, meanIsAvg: wfAdaptive.meanIsAvg,
        foldDetail: wfAdaptive.folds },
      frozen: { stats: wfFrozen.stats, folds: wfFrozen.folds.length,
        foldsPositive: wfFrozen.foldsPositive, meanIsAvg: wfFrozen.meanIsAvg,
        foldDetail: wfFrozen.folds },
    },
    nullTest: { ...nullTest, nullAvgs: nullTest.nullAvgs.slice(0, 2000) },
    monteCarlo: mc,
    verdict,
  };

  writeFileSync(join(OUT_DIR, 'nifty-results.json'), JSON.stringify(results, null, 2));
  writeFileSync(join(OUT_DIR, 'nifty-report.html'), renderNiftyStandalone(results));
  writeFileSync(join(OUT_DIR, 'nifty-report.artifact.html'), renderNiftyReport(results));
  log(`\nWrote ${join(OUT_DIR, 'nifty-results.json')}`);
  log(`Wrote ${join(OUT_DIR, 'nifty-report.html')}`);
  log(`Done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

function isMonotonicDecreasing(xs: number[]): boolean {
  const v = xs.filter(Number.isFinite);
  for (let i = 1; i < v.length; i++) if (v[i] > v[i - 1] + 1e-9) return false;
  return true;
}

export interface Gate { gate: string; pass: boolean; detail: string }

/**
 * Gates fixed before the run. Gate 9 is the one that matters most and is the
 * one this environment cannot settle: it asks whether the edge survives the
 * implied-volatility floor that actually prevails in the market.
 */
export function decideVerdict(x: {
  avgReturn: number; tStat: number; gateFlipsSign: boolean; monotonic: boolean;
  oosAvg: number; foldsPositive: number; folds: number; pValue: number;
  breakevenIvMultiple: number; survivesRealisticFloor: boolean; costSurvives: boolean;
}): { verdict: 'GO' | 'CONDITIONAL GO' | 'NO-GO'; reasons: Gate[]; passed: number; total: number } {
  const reasons: Gate[] = [
    { gate: 'Positive expectancy in the gated regime', pass: x.avgReturn > 0,
      detail: `${(x.avgReturn * 100).toFixed(1)}% mean return on premium` },
    { gate: 'Edge is significant at t > 2', pass: Number.isFinite(x.tStat) && x.tStat > 2,
      detail: `t = ${x.tStat.toFixed(2)}` },
    { gate: 'Gate flips the sign vs buying every week', pass: x.gateFlipsSign,
      detail: x.gateFlipsSign ? 'ungated buying loses, gated buying gains' : 'gate does not change the sign' },
    { gate: 'Rent ratio falls monotonically with volatility', pass: x.monotonic,
      detail: x.monotonic ? 'ordering holds across all five buckets' : 'ordering breaks' },
    { gate: 'Out-of-sample expectancy positive', pass: x.oosAvg > 0,
      detail: `walk-forward OOS mean ${(x.oosAvg * 100).toFixed(1)}%` },
    { gate: 'Majority of OOS folds positive',
      pass: x.folds > 0 && x.foldsPositive / x.folds >= 0.6,
      detail: `${x.foldsPositive}/${x.folds} folds` },
    { gate: 'Beats a random-entry buyer at p < 0.05', pass: x.pValue < 0.05,
      detail: `p = ${x.pValue.toFixed(4)}` },
    { gate: 'Breakeven IV above 1.30x realised', pass: x.breakevenIvMultiple > 1.3,
      detail: `edge dies at IV = ${x.breakevenIvMultiple.toFixed(2)}x trailing RV` },
    { gate: 'Survives a realistic 12% IV floor', pass: x.survivesRealisticFloor,
      detail: x.survivesRealisticFloor ? 'still positive' : 'edge is negative once IV cannot fall below 12%' },
    { gate: 'Survives 4x slippage', pass: x.costSurvives,
      detail: x.costSurvives ? 'positive at 2% per side' : 'dies on friction' },
  ];
  const passed = reasons.filter((r) => r.pass).length;
  return {
    verdict: passed === reasons.length ? 'GO' : passed >= 7 ? 'CONDITIONAL GO' : 'NO-GO',
    reasons, passed, total: reasons.length,
  };
}

main();
