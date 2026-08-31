/**
 * Phase 4 -- parameter optimisation and stability analysis.
 *
 * The goal is NOT to find the best parameter set. It is to find out whether a
 * stable *region* exists. A single tall spike surrounded by losing neighbours
 * is a fitting artefact; a broad plateau is a plausible edge. Every ranking
 * here is therefore done on a neighbourhood-averaged score, never on the peak.
 */

import { DEFAULT_COSTS, runBacktest } from './backtest.js';
import { computeFeatures, DEFAULT_PARAMS } from './features.js';
import { computeMetrics } from './metrics.js';
import { mean, stdev } from './stats.js';
import type { AlignedSeries, CostModel, FeatureSet, Metrics, StrategyParams } from './types.js';

export interface GridAxis<K extends keyof StrategyParams = keyof StrategyParams> {
  key: K;
  values: StrategyParams[K][];
}

/** Reads one parameter off a config without weakening StrategyParams' type. */
function paramValue(p: StrategyParams, key: keyof StrategyParams): StrategyParams[keyof StrategyParams] {
  return p[key];
}

export function buildGrid(base: StrategyParams, axes: GridAxis[]): StrategyParams[] {
  let out: StrategyParams[] = [{ ...base }];
  for (const axis of axes) {
    const next: StrategyParams[] = [];
    for (const p of out) {
      for (const v of axis.values) {
        next.push({ ...p, [axis.key]: v } as StrategyParams);
      }
    }
    out = next;
  }
  return out;
}

export interface GridPoint {
  params: StrategyParams;
  metrics: Metrics;
  score: number;
}

export interface SweepResult {
  points: GridPoint[];
  axes: GridAxis[];
  /** Fraction of the grid with a positive Sharpe -- the breadth of the edge. */
  positiveFraction: number;
  sharpeMean: number;
  sharpeStd: number;
  best: GridPoint;
  /** Best point after neighbourhood smoothing: the robust choice. */
  bestRobust: GridPoint;
  robustScore: number;
}

export function sweep(
  series: AlignedSeries,
  base: StrategyParams,
  axes: GridAxis[],
  costs: CostModel = DEFAULT_COSTS,
  range?: { fromIndex?: number; toIndex?: number },
): SweepResult {
  const grid = buildGrid(base, axes);
  const featureCache = new Map<string, FeatureSet>();
  const points: GridPoint[] = [];

  for (const p of grid) {
    const key = `${p.betaWindow}|${p.residHorizon}|${p.zWindow}|${p.useResidual}`;
    let f = featureCache.get(key);
    if (!f) {
      f = computeFeatures(series, p);
      featureCache.set(key, f);
    }
    const r = runBacktest(f, p, { costs, ...range });
    const m = computeMetrics(r);
    points.push({ params: p, metrics: m, score: m.sharpe });
  }

  const sharpes = points.map((p) => p.metrics.sharpe).filter(Number.isFinite);
  const best = points.reduce((a, b) => (b.score > a.score ? b : a), points[0]);

  // Neighbourhood smoothing: score each point by the mean Sharpe of itself and
  // every grid point one step away on a single axis.
  const robust = points.map((pt) => ({
    pt,
    robust: mean(neighbourhood(pt, points, axes).map((q) => q.metrics.sharpe)),
  }));
  const bestRobustEntry = robust.reduce((a, b) => (b.robust > a.robust ? b : a), robust[0]);

  return {
    points,
    axes,
    positiveFraction: sharpes.length ? sharpes.filter((s) => s > 0).length / sharpes.length : 0,
    sharpeMean: mean(sharpes),
    sharpeStd: stdev(sharpes),
    best,
    bestRobust: bestRobustEntry.pt,
    robustScore: bestRobustEntry.robust,
  };
}

/** The point itself plus all grid points differing on exactly one axis by one step. */
function neighbourhood(pt: GridPoint, all: GridPoint[], axes: GridAxis[]): GridPoint[] {
  const out = [pt];
  for (const axis of axes) {
    const vals = axis.values;
    const cur = paramValue(pt.params, axis.key);
    const idx = vals.findIndex((v) => v === cur);
    if (idx < 0) continue;
    for (const step of [-1, 1]) {
      const j = idx + step;
      if (j < 0 || j >= vals.length) continue;
      const target = vals[j];
      const match = all.find((q) => {
        if (paramValue(q.params, axis.key) !== target) return false;
        return axes.every(
          (a2) => a2.key === axis.key || paramValue(q.params, a2.key) === paramValue(pt.params, a2.key),
        );
      });
      if (match) out.push(match);
    }
  }
  return out;
}

/** Collapses the sweep onto two axes for a heatmap, averaging over the rest. */
export function heatmap(
  s: SweepResult,
  xKey: keyof StrategyParams,
  yKey: keyof StrategyParams,
  metric: (m: Metrics) => number = (m) => m.sharpe,
): { x: unknown[]; y: unknown[]; z: number[][] } {
  const xs = [...new Set(s.points.map((p) => paramValue(p.params, xKey)))];
  const ys = [...new Set(s.points.map((p) => paramValue(p.params, yKey)))];
  const z = ys.map((yv) =>
    xs.map((xv) => {
      const cell = s.points.filter(
        (p) => paramValue(p.params, xKey) === xv && paramValue(p.params, yKey) === yv,
      );
      return cell.length ? mean(cell.map((p) => metric(p.metrics))) : NaN;
    }),
  );
  return { x: xs, y: ys, z };
}

/** Ablation: turn one mechanism off at a time and measure what it was worth. */
export interface Ablation {
  name: string;
  description: string;
  sharpe: number;
  cagr: number;
  maxDD: number;
  trades: number;
  deltaSharpe: number;
}

export function ablationStudy(
  series: AlignedSeries,
  params: StrategyParams,
  costs: CostModel = DEFAULT_COSTS,
): Ablation[] {
  const runOne = (p: StrategyParams) => {
    const f = computeFeatures(series, p);
    return computeMetrics(runBacktest(f, p, { costs }));
  };
  const baseM = runOne(params);

  const variants: Array<{ name: string; description: string; p: StrategyParams }> = [
    { name: 'Full model', description: 'All mechanisms enabled', p: params },
    {
      name: 'No participation gate',
      description: 'Trade RSS direction regardless of PAR (pure residual momentum)',
      p: { ...params, parHigh: -99, parLow: -100, enableReversion: false },
    },
    {
      name: 'No residual (raw returns)',
      description: 'Bypass the BTC regression: score raw SOL momentum instead of the residual',
      p: { ...params, useResidual: false },
    },
    {
      name: 'Continuation leg only',
      description: 'Drop the low-participation reversion leg',
      p: { ...params, enableReversion: false },
    },
    {
      name: 'Reversion leg only',
      description: 'Drop the high-participation continuation leg',
      p: { ...params, enableContinuation: false },
    },
    {
      name: 'No regime guards',
      description: 'Remove the volatility and beta-stability filters',
      p: { ...params, maxVolPercentile: 1.1, maxBetaInstabilityPct: 1.1 },
    },
    {
      name: 'Long only',
      description: 'Spot-style: no short exposure',
      p: { ...params, allowShorts: false },
    },
  ];

  return variants.map((v) => {
    const m = runOne(v.p);
    return {
      name: v.name,
      description: v.description,
      sharpe: m.sharpe,
      cagr: m.cagr,
      maxDD: m.maxDrawdown,
      trades: m.trades,
      deltaSharpe: m.sharpe - baseM.sharpe,
    };
  });
}

/** Cost sensitivity: how much friction does the edge survive? */
export function costSensitivity(
  series: AlignedSeries,
  params: StrategyParams,
  multipliers: number[] = [0, 0.5, 1, 1.5, 2, 3, 4],
): Array<{ multiplier: number; roundTripBps: number; sharpe: number; cagr: number; trades: number }> {
  const f = computeFeatures(series, params);
  return multipliers.map((k) => {
    const costs: CostModel = {
      feeBps: DEFAULT_COSTS.feeBps * k,
      slippageBps: DEFAULT_COSTS.slippageBps * k,
      fundingBpsPerYear: DEFAULT_COSTS.fundingBpsPerYear * k,
    };
    const m = computeMetrics(runBacktest(f, params, { costs }));
    return {
      multiplier: k,
      roundTripBps: (costs.feeBps + costs.slippageBps) * 2,
      sharpe: m.sharpe,
      cagr: m.cagr,
      trades: m.trades,
    };
  });
}

export { DEFAULT_PARAMS };
