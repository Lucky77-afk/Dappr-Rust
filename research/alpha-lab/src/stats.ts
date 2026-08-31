/** Small, dependency-free numeric helpers used across the harness. */

export const TRADING_DAYS = 365; // crypto trades every day

export function mean(xs: number[]): number {
  if (xs.length === 0) return NaN;
  let s = 0;
  for (const x of xs) s += x;
  return s / xs.length;
}

/** Sample standard deviation (n-1). */
export function stdev(xs: number[]): number {
  const n = xs.length;
  if (n < 2) return NaN;
  const m = mean(xs);
  let s = 0;
  for (const x of xs) s += (x - m) * (x - m);
  return Math.sqrt(s / (n - 1));
}

export function sum(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

/** Linear-interpolated quantile of an unsorted array. `q` in [0,1]. */
export function quantile(xs: number[], q: number): number {
  const v = xs.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (v.length === 0) return NaN;
  const pos = (v.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return v[lo];
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}

/**
 * Rolling OLS of y on x over `win` observations ending at each index.
 * Returns slope, intercept and R^2; entries before the window fills are NaN.
 *
 * Uses the closed-form two-variable solution rather than a matrix solve --
 * it is exact here and keeps the harness dependency-free.
 */
export function rollingOLS(
  y: number[],
  x: number[],
  win: number,
): { slope: number[]; intercept: number[]; r2: number[] } {
  const n = y.length;
  const slope = new Array<number>(n).fill(NaN);
  const intercept = new Array<number>(n).fill(NaN);
  const r2 = new Array<number>(n).fill(NaN);

  for (let i = win - 1; i < n; i++) {
    let sx = 0, sy = 0, sxx = 0, sxy = 0, syy = 0, m = 0;
    for (let j = i - win + 1; j <= i; j++) {
      const xv = x[j];
      const yv = y[j];
      if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
      sx += xv; sy += yv; sxx += xv * xv; sxy += xv * yv; syy += yv * yv; m++;
    }
    if (m < 3) continue;
    const varX = sxx - (sx * sx) / m;
    if (varX <= 1e-16) continue;
    const covXY = sxy - (sx * sy) / m;
    const b = covXY / varX;
    const a = sy / m - b * (sx / m);
    const varY = syy - (sy * sy) / m;
    slope[i] = b;
    intercept[i] = a;
    r2[i] = varY > 1e-16 ? (covXY * covXY) / (varX * varY) : 0;
  }
  return { slope, intercept, r2 };
}

/** Rolling sum over `win` bars, NaN-safe (NaN inputs contribute 0). */
export function rollingSum(xs: number[], win: number): number[] {
  const out = new Array<number>(xs.length).fill(NaN);
  for (let i = win - 1; i < xs.length; i++) {
    let s = 0;
    let ok = true;
    for (let j = i - win + 1; j <= i; j++) {
      if (!Number.isFinite(xs[j])) { ok = false; break; }
      s += xs[j];
    }
    if (ok) out[i] = s;
  }
  return out;
}

export function rollingMean(xs: number[], win: number): number[] {
  const s = rollingSum(xs, win);
  return s.map((v) => (Number.isFinite(v) ? v / win : NaN));
}

export function rollingStdev(xs: number[], win: number): number[] {
  const out = new Array<number>(xs.length).fill(NaN);
  for (let i = win - 1; i < xs.length; i++) {
    const slice = xs.slice(i - win + 1, i + 1);
    if (slice.some((v) => !Number.isFinite(v))) continue;
    out[i] = stdev(slice);
  }
  return out;
}

/**
 * Rolling z-score: (x_t - mean_win) / stdev_win, all computed on data up to
 * and including bar t. Nothing here peeks forward.
 */
export function rollingZScore(xs: number[], win: number): number[] {
  const mu = rollingMean(xs, win);
  const sd = rollingStdev(xs, win);
  return xs.map((v, i) => {
    if (!Number.isFinite(v) || !Number.isFinite(mu[i]) || !Number.isFinite(sd[i]) || sd[i] < 1e-12) {
      return NaN;
    }
    return (v - mu[i]) / sd[i];
  });
}

/** Fraction of the trailing `win` observations that are <= the current value. */
export function rollingPercentileRank(xs: number[], win: number): number[] {
  const out = new Array<number>(xs.length).fill(NaN);
  for (let i = win - 1; i < xs.length; i++) {
    const cur = xs[i];
    if (!Number.isFinite(cur)) continue;
    let below = 0;
    let count = 0;
    for (let j = i - win + 1; j <= i; j++) {
      if (!Number.isFinite(xs[j])) continue;
      count++;
      if (xs[j] <= cur) below++;
    }
    if (count > 0) out[i] = below / count;
  }
  return out;
}

/** Wilder's ATR. */
export function atr(high: number[], low: number[], close: number[], win: number): number[] {
  const n = close.length;
  const tr = new Array<number>(n).fill(NaN);
  for (let i = 1; i < n; i++) {
    tr[i] = Math.max(
      high[i] - low[i],
      Math.abs(high[i] - close[i - 1]),
      Math.abs(low[i] - close[i - 1]),
    );
  }
  const out = new Array<number>(n).fill(NaN);
  let acc = 0;
  for (let i = 1; i <= win; i++) acc += tr[i];
  if (n > win) out[win] = acc / win;
  for (let i = win + 1; i < n; i++) {
    out[i] = (out[i - 1] * (win - 1) + tr[i]) / win;
  }
  return out;
}

/** Deterministic PRNG (mulberry32) so every stress test is reproducible. */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates shuffle against a supplied PRNG. */
export function shuffle<T>(xs: T[], rng: () => number): T[] {
  const a = xs.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Abramowitz & Stegun 7.1.26 error function, ~1e-7 absolute accuracy. */
export function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-ax * ax);
  return sign * y;
}

/** Standard normal CDF. */
export function normCdf(z: number): number {
  return 0.5 * (1 + erf(z / Math.SQRT2));
}

/** Skewness (population-style, matching the SR-adjustment literature). */
export function skewness(xs: number[]): number {
  const v = xs.filter(Number.isFinite);
  const n = v.length;
  if (n < 3) return 0;
  const m = mean(v);
  const sd = stdev(v);
  if (!Number.isFinite(sd) || sd < 1e-12) return 0;
  return sum(v.map((x) => ((x - m) / sd) ** 3)) / n;
}

/** Excess kurtosis + 3, i.e. the raw fourth standardised moment. */
export function kurtosis(xs: number[]): number {
  const v = xs.filter(Number.isFinite);
  const n = v.length;
  if (n < 4) return 3;
  const m = mean(v);
  const sd = stdev(v);
  if (!Number.isFinite(sd) || sd < 1e-12) return 3;
  return sum(v.map((x) => ((x - m) / sd) ** 4)) / n;
}
