/**
 * Black-Scholes pricing and Greeks for European index options.
 *
 * Nifty options are European and cash-settled, so plain Black-Scholes is the
 * right model -- no early-exercise adjustment is needed. Dividends are folded
 * into the carry term `q`; for an index-tracking series that already includes
 * distributions, leave `q` at 0 and set `r` to the risk-free rate.
 *
 * Every function here is pure and takes time in YEARS.
 */

import { erf } from '../stats.js';

export const normCdf = (z: number): number => 0.5 * (1 + erf(z / Math.SQRT2));
export const normPdf = (z: number): number => Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);

export interface BsInputs {
  /** Spot price of the underlying. */
  s: number;
  /** Strike. */
  k: number;
  /** Time to expiry in years. */
  t: number;
  /** Annualised implied volatility, as a fraction (0.14 = 14%). */
  iv: number;
  /** Risk-free rate, annualised fraction. */
  r?: number;
  /** Continuous dividend/carry yield. */
  q?: number;
}

export interface Greeks {
  price: number;
  delta: number;
  gamma: number;
  /** Per YEAR. Divide by 365 for the per-calendar-day decay. */
  theta: number;
  /** Per 1.00 (100 vol points) change in IV. */
  vega: number;
}

function d1d2({ s, k, t, iv, r = 0, q = 0 }: BsInputs): [number, number] {
  const vt = iv * Math.sqrt(t);
  const d1 = (Math.log(s / k) + (r - q + 0.5 * iv * iv) * t) / vt;
  return [d1, d1 - vt];
}

/** Price and Greeks of a single European option. */
export function bs(inputs: BsInputs, type: 'call' | 'put'): Greeks {
  const { s, k, t, iv, r = 0, q = 0 } = inputs;

  // At or past expiry the option is worth its intrinsic value and nothing else.
  if (!(t > 0) || !(iv > 0) || !(s > 0) || !(k > 0)) {
    const intrinsic = type === 'call' ? Math.max(0, s - k) : Math.max(0, k - s);
    const delta = type === 'call' ? (s > k ? 1 : 0) : s < k ? -1 : 0;
    return { price: intrinsic, delta, gamma: 0, theta: 0, vega: 0 };
  }

  const [d1, d2] = d1d2(inputs);
  const dfR = Math.exp(-r * t);
  const dfQ = Math.exp(-q * t);
  const nd1 = normCdf(d1);
  const nd2 = normCdf(d2);
  const pdf = normPdf(d1);

  const gamma = (dfQ * pdf) / (s * iv * Math.sqrt(t));
  const vega = s * dfQ * pdf * Math.sqrt(t);

  if (type === 'call') {
    const price = s * dfQ * nd1 - k * dfR * nd2;
    const theta =
      (-(s * dfQ * pdf * iv) / (2 * Math.sqrt(t))) - r * k * dfR * nd2 + q * s * dfQ * nd1;
    return { price, delta: dfQ * nd1, gamma, theta, vega };
  }

  const price = k * dfR * normCdf(-d2) - s * dfQ * normCdf(-d1);
  const theta =
    (-(s * dfQ * pdf * iv) / (2 * Math.sqrt(t))) + r * k * dfR * normCdf(-d2) - q * s * dfQ * normCdf(-d1);
  return { price, delta: -dfQ * normCdf(-d1), gamma, theta, vega };
}

/** A long ATM (or any-strike) straddle: one call plus one put on the same strike. */
export function straddle(inputs: BsInputs): Greeks {
  const c = bs(inputs, 'call');
  const p = bs(inputs, 'put');
  return {
    price: c.price + p.price,
    delta: c.delta + p.delta,
    gamma: c.gamma + p.gamma,
    theta: c.theta + p.theta,
    vega: c.vega + p.vega,
  };
}

/**
 * The move an ATM straddle must make by expiry just to return its premium.
 * Expressed as a fraction of spot. This is the single most useful number for
 * an option buyer, and the whole strategy is a rule for keeping it small.
 */
export function straddleBreakeven(s: number, iv: number, t: number, r = 0): number {
  const price = straddle({ s, k: s, t, iv, r }).price;
  return s > 0 ? price / s : NaN;
}

/**
 * Closed-form approximation of the ATM straddle price: ~0.7979 * S * iv * sqrt(t).
 * Handy as a sanity check on the full formula and for quick mental maths.
 */
export function straddleApprox(s: number, iv: number, t: number): number {
  return Math.sqrt(2 / Math.PI) * s * iv * Math.sqrt(t);
}

/**
 * Newton solve for the implied volatility of an observed option price.
 * Falls back to bisection when vega collapses (deep ITM/OTM or near expiry).
 */
export function impliedVol(
  price: number,
  inputs: Omit<BsInputs, 'iv'>,
  type: 'call' | 'put',
  guess = 0.2,
): number {
  let iv = guess;
  for (let i = 0; i < 60; i++) {
    const g = bs({ ...inputs, iv }, type);
    const diff = g.price - price;
    if (Math.abs(diff) < 1e-8) return iv;
    if (g.vega < 1e-10) break;
    const step = diff / g.vega;
    iv = Math.max(1e-6, Math.min(5, iv - step));
  }
  let lo = 1e-6;
  let hi = 5;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (bs({ ...inputs, iv: mid }, type).price > price) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}
