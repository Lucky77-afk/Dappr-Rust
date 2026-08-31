/**
 * Phase 2 -- data pipeline.
 *
 * Loads daily OHLCV for the traded asset and the risk factor, aligns them on a
 * common date index, and screens out the bars that would poison a backtest
 * (partial last bar, zero-volume stubs, gaps).
 *
 * Source of the bundled CSVs: Alpha Vantage `DIGITAL_CURRENCY_DAILY`. Refresh
 * them with `npm run alpha:fetch` (see fetch.ts) or drop in any CSV with the
 * header `date,open,high,low,close,volume`.
 */

import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AlignedSeries, Bar } from './types.js';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = join(HERE, '..', 'data');

export function loadCsv(path: string): Bar[] {
  if (!existsSync(path)) {
    throw new Error(`Data file not found: ${path}. Run the fetch script or place a CSV there.`);
  }
  const text = readFileSync(path, 'utf8').replace(/\r\n/g, '\n').trim();
  const lines = text.split('\n');
  const header = lines[0].toLowerCase().split(',').map((s) => s.trim());
  const idx = (name: string) => {
    const i = header.indexOf(name);
    if (i < 0) throw new Error(`Column "${name}" missing in ${path} (header: ${header.join(',')})`);
    return i;
  };
  const [di, oi, hi, li, ci, vi] = [
    idx('date'), idx('open'), idx('high'), idx('low'), idx('close'), idx('volume'),
  ];

  const bars: Bar[] = [];
  for (let i = 1; i < lines.length; i++) {
    const p = lines[i].split(',');
    if (p.length < 6) continue;
    const bar: Bar = {
      date: p[di].trim().slice(0, 10),
      open: Number(p[oi]),
      high: Number(p[hi]),
      low: Number(p[li]),
      close: Number(p[ci]),
      volume: Number(p[vi]),
    };
    if (![bar.open, bar.high, bar.low, bar.close].every((v) => Number.isFinite(v) && v > 0)) continue;
    bars.push(bar);
  }
  bars.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  // Keep the last observation for any duplicated date.
  const byDate = new Map<string, Bar>();
  for (const b of bars) byDate.set(b.date, b);
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

export interface LoadOptions {
  assetFile?: string;
  factorFile?: string;
  /** Inclusive ISO start date. */
  start?: string;
  /** Inclusive ISO end date. */
  end?: string;
  /**
   * Drop the final bar when its volume is a small fraction of the trailing
   * median -- that is the still-forming session, and trading it is look-ahead.
   */
  dropPartialLastBar?: boolean;
}

/**
 * Aligns asset and factor on the intersection of their dates. Only bars where
 * BOTH assets printed are kept, so the regression never mixes a stale factor
 * quote with a fresh asset quote.
 */
export function loadAligned(opts: LoadOptions = {}): AlignedSeries {
  const assetFile = opts.assetFile ?? join(DATA_DIR, 'SOLUSD_1d.csv');
  const factorFile = opts.factorFile ?? join(DATA_DIR, 'BTCUSD_1d.csv');

  let asset = loadCsv(assetFile);
  let factor = loadCsv(factorFile);

  if (opts.dropPartialLastBar !== false) {
    asset = dropPartialLastBar(asset);
    factor = dropPartialLastBar(factor);
  }

  const factorByDate = new Map(factor.map((b) => [b.date, b]));
  const dates: string[] = [];
  const a: Bar[] = [];
  const f: Bar[] = [];
  for (const bar of asset) {
    if (opts.start && bar.date < opts.start) continue;
    if (opts.end && bar.date > opts.end) continue;
    const fb = factorByDate.get(bar.date);
    if (!fb) continue;
    dates.push(bar.date);
    a.push(bar);
    f.push(fb);
  }
  if (dates.length === 0) throw new Error('No overlapping dates between asset and factor series.');
  return { dates, asset: a, factor: f };
}

/**
 * A session that is still printing shows a volume far below its neighbours.
 * Anything under 20% of the trailing 20-bar median is treated as incomplete.
 */
export function dropPartialLastBar(bars: Bar[]): Bar[] {
  if (bars.length < 25) return bars;
  const tail = bars.slice(-21, -1).map((b) => b.volume).filter((v) => v > 0).sort((x, y) => x - y);
  if (tail.length === 0) return bars;
  const median = tail[Math.floor(tail.length / 2)];
  const last = bars[bars.length - 1];
  if (median > 0 && last.volume > 0 && last.volume < 0.2 * median) return bars.slice(0, -1);
  return bars;
}

/** Reports the data hygiene checks that back the "data purity" claim in the report. */
export interface DataAudit {
  symbolBars: number;
  factorBars: number;
  alignedBars: number;
  start: string;
  end: string;
  calendarDays: number;
  missingDays: number;
  maxGapDays: number;
  zeroVolumeBars: number;
  duplicateDates: number;
  nonPositivePrices: number;
  suspectMoves: string[];
}

export function auditData(series: AlignedSeries): DataAudit {
  const { dates, asset } = series;
  const first = new Date(dates[0] + 'T00:00:00Z').getTime();
  const last = new Date(dates[dates.length - 1] + 'T00:00:00Z').getTime();
  const calendarDays = Math.round((last - first) / 86400000) + 1;

  let maxGap = 0;
  for (let i = 1; i < dates.length; i++) {
    const gap = Math.round(
      (new Date(dates[i] + 'T00:00:00Z').getTime() -
        new Date(dates[i - 1] + 'T00:00:00Z').getTime()) /
        86400000,
    );
    if (gap > maxGap) maxGap = gap;
  }

  // Flag single-bar moves beyond 40%: usually a bad print rather than a market.
  const suspect: string[] = [];
  for (let i = 1; i < asset.length; i++) {
    const chg = Math.abs(asset[i].close / asset[i - 1].close - 1);
    if (chg > 0.4) suspect.push(`${dates[i]} ${(chg * 100).toFixed(1)}%`);
  }

  return {
    symbolBars: asset.length,
    factorBars: series.factor.length,
    alignedBars: dates.length,
    start: dates[0],
    end: dates[dates.length - 1],
    calendarDays,
    missingDays: calendarDays - dates.length,
    maxGapDays: maxGap,
    zeroVolumeBars: asset.filter((b) => !(b.volume > 0)).length,
    duplicateDates: dates.length - new Set(dates).size,
    nonPositivePrices: asset.filter((b) => b.low <= 0 || b.close <= 0).length,
    suspectMoves: suspect.slice(0, 12),
  };
}
