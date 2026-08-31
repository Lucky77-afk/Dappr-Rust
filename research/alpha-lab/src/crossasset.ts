/**
 * Cross-asset validation.
 *
 * A single-asset backtest cannot distinguish "this mechanism is real" from
 * "this asset happened to behave this way". The residual-momentum thesis is
 * not about SOL specifically -- it claims that ANY high-beta altcoin carries an
 * idiosyncratic component that BTC does not explain, and that the participation
 * gate separates informed flow from noise in that component.
 *
 * So we re-run the frozen configuration, unchanged, on other alts against the
 * same BTC factor. No refitting, no per-asset tuning. If the mechanism only
 * works on the asset it was designed on, it is a coincidence.
 */

import { join } from 'node:path';
import { DEFAULT_COSTS, runBacktest } from './backtest.js';
import { DATA_DIR, loadAligned } from './data.js';
import { computeFeatures } from './features.js';
import { buyHoldMetrics, computeMetrics } from './metrics.js';
import { walkForward } from './walkforward.js';
import { mean } from './stats.js';
import type { CostModel, StrategyParams } from './types.js';

export interface AssetResult {
  symbol: string;
  bars: number;
  start: string;
  end: string;
  meanBeta: number;
  meanR2: number;
  isSharpe: number;
  isCagr: number;
  isMaxDD: number;
  trades: number;
  oosSharpe: number;
  oosReturn: number;
  oosFoldsPositive: number;
  oosFolds: number;
  buyHoldSharpe: number;
  error?: string;
}

export function crossAssetTest(
  symbols: string[],
  params: StrategyParams,
  factorFile = join(DATA_DIR, 'BTCUSD_1d.csv'),
  costs: CostModel = DEFAULT_COSTS,
  wf = { trainBars: 365, testBars: 90, warmupBars: 220 },
): AssetResult[] {
  const out: AssetResult[] = [];
  for (const symbol of symbols) {
    try {
      const series = loadAligned({
        assetFile: join(DATA_DIR, `${symbol}_1d.csv`),
        factorFile,
      });
      const f = computeFeatures(series, params);
      const m = computeMetrics(runBacktest(f, params, { costs }));
      const bh = buyHoldMetrics(f.close, f.dates);
      // Single-config walk-forward: parameters are frozen, so the "training"
      // window only advances the clock. This is a pure OOS track record.
      const w = walkForward(series, [params], { ...wf, costs });
      out.push({
        symbol,
        bars: series.dates.length,
        start: series.dates[0],
        end: series.dates[series.dates.length - 1],
        meanBeta: mean(f.beta.filter(Number.isFinite)),
        meanR2: mean(f.rSquared.filter(Number.isFinite)),
        isSharpe: m.sharpe,
        isCagr: m.cagr,
        isMaxDD: m.maxDrawdown,
        trades: m.trades,
        oosSharpe: w.metrics.sharpe,
        oosReturn: w.metrics.totalReturn,
        oosFoldsPositive: w.foldsPositive,
        oosFolds: w.folds.length,
        buyHoldSharpe: bh.sharpe,
      });
    } catch (e) {
      out.push({
        symbol, bars: 0, start: '', end: '', meanBeta: NaN, meanR2: NaN,
        isSharpe: NaN, isCagr: NaN, isMaxDD: NaN, trades: 0,
        oosSharpe: NaN, oosReturn: NaN, oosFoldsPositive: 0, oosFolds: 0,
        buyHoldSharpe: NaN, error: (e as Error).message,
      });
    }
  }
  return out;
}
