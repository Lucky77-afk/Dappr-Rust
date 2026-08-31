/**
 * NSE index-option cost model, from the buyer's side.
 *
 * Option-buying economics live or die on friction, and the Indian stack is
 * unusual in three ways that a generic percentage-of-notional model gets wrong:
 *
 *   1. Brokerage is a FLAT rupee amount per order, so its percentage cost falls
 *      as size rises. A one-lot straddle pays a very different effective rate
 *      from a twenty-lot straddle.
 *   2. STT on the sell side is charged on PREMIUM, but STT on an option left to
 *      expire in-the-money is charged on INTRINSIC value -- a different and much
 *      larger base. A straddle held to expiry always has one ITM leg, so this
 *      charge always applies. Most backtests miss it entirely.
 *   3. Everything except STT and stamp duty attracts 18% GST.
 *
 * RATES CHANGE. These are the defaults this study used; they are all
 * overridable, and you should check them against your broker's current contract
 * note before trusting any number downstream.
 */

export interface IndiaOptionCosts {
  /** Flat brokerage per executed order, in rupees. Discount brokers: 20. */
  brokeragePerOrder: number;
  /** STT on the SELL side, as a fraction of premium turnover. 0.001 = 0.10%. */
  sttSellOnPremium: number;
  /** STT on exercise of an ITM option, as a fraction of INTRINSIC value. */
  sttExerciseOnIntrinsic: number;
  /** NSE transaction charge, fraction of premium turnover, both sides. */
  exchangeTxn: number;
  /** SEBI turnover fee, fraction of premium turnover. */
  sebiFee: number;
  /** GST on (brokerage + exchange + SEBI). */
  gst: number;
  /** Stamp duty, fraction of premium, BUY side only. */
  stampDutyBuy: number;
  /** Half-spread paid on entry and exit, as a fraction of the option premium. */
  slippageFrac: number;
}

/**
 * Defaults as used in this study (retail discount broker, NSE index options).
 * STT on premium sale moved to 0.10% in Oct 2024; the exercise charge is the
 * long-standing 0.125% of intrinsic.
 */
export const DEFAULT_INDIA_COSTS: IndiaOptionCosts = {
  brokeragePerOrder: 20,
  sttSellOnPremium: 0.001,
  sttExerciseOnIntrinsic: 0.00125,
  exchangeTxn: 0.00035,
  sebiFee: 0.000001,
  gst: 0.18,
  stampDutyBuy: 0.00003,
  slippageFrac: 0.005,
};

export interface CostBreakdown {
  brokerage: number;
  stt: number;
  exchange: number;
  sebi: number;
  gst: number;
  stamp: number;
  slippage: number;
  total: number;
}

const empty = (): CostBreakdown => ({
  brokerage: 0, stt: 0, exchange: 0, sebi: 0, gst: 0, stamp: 0, slippage: 0, total: 0,
});

function finalise(c: CostBreakdown, gstRate: number): CostBreakdown {
  c.gst = (c.brokerage + c.exchange + c.sebi) * gstRate;
  c.total = c.brokerage + c.stt + c.exchange + c.sebi + c.gst + c.stamp + c.slippage;
  return c;
}

/**
 * Cost of BUYING `legs` option legs at the given premiums (in points).
 * `qty` is the total contract quantity per leg (lots x lot size).
 */
export function buyCost(
  premiums: number[],
  qty: number,
  cfg: IndiaOptionCosts = DEFAULT_INDIA_COSTS,
): CostBreakdown {
  const c = empty();
  const turnover = premiums.reduce((a, p) => a + p, 0) * qty;
  c.brokerage = cfg.brokeragePerOrder * premiums.length;
  c.exchange = turnover * cfg.exchangeTxn;
  c.sebi = turnover * cfg.sebiFee;
  c.stamp = turnover * cfg.stampDutyBuy;
  c.slippage = turnover * cfg.slippageFrac;
  // No STT on the buy side of an option.
  return finalise(c, cfg.gst);
}

/**
 * Cost of SELLING `legs` back before expiry, at the given premiums.
 */
export function sellCost(
  premiums: number[],
  qty: number,
  cfg: IndiaOptionCosts = DEFAULT_INDIA_COSTS,
): CostBreakdown {
  const c = empty();
  const turnover = premiums.reduce((a, p) => a + p, 0) * qty;
  c.brokerage = cfg.brokeragePerOrder * premiums.length;
  c.stt = turnover * cfg.sttSellOnPremium;
  c.exchange = turnover * cfg.exchangeTxn;
  c.sebi = turnover * cfg.sebiFee;
  c.slippage = turnover * cfg.slippageFrac;
  return finalise(c, cfg.gst);
}

/**
 * Cost of LETTING legs expire. Worthless legs cost nothing. Any leg finishing
 * in the money is auto-exercised and attracts STT on its intrinsic value -- the
 * charge that quietly eats held-to-expiry straddles.
 *
 * `intrinsics` are per-unit intrinsic values in points, one per leg.
 */
export function expiryCost(
  intrinsics: number[],
  qty: number,
  cfg: IndiaOptionCosts = DEFAULT_INDIA_COSTS,
): CostBreakdown {
  const c = empty();
  const itm = intrinsics.filter((v) => v > 0);
  if (itm.length === 0) return finalise(c, cfg.gst); // everything expired worthless
  const intrinsicTurnover = itm.reduce((a, v) => a + v, 0) * qty;
  c.stt = intrinsicTurnover * cfg.sttExerciseOnIntrinsic;
  // No brokerage, exchange fee or slippage on auto-exercise.
  return finalise(c, cfg.gst);
}

/** Contract specs. Both have changed before and are inputs, not constants. */
export interface ContractSpec {
  /** Contract multiplier. Nifty lot size was 75 at the time of writing. */
  lotSize: number;
  /** Minimum price increment, in index points. */
  tickSize: number;
}

export const NIFTY_SPEC: ContractSpec = { lotSize: 75, tickSize: 0.05 };

/**
 * Round-trip cost of a straddle expressed as a fraction of premium paid -- the
 * comparable number when reasoning about whether an edge survives friction.
 */
export function roundTripCostFraction(
  straddlePremium: number,
  qty: number,
  opts: { heldToExpiry: boolean; intrinsicAtExpiry?: number } = { heldToExpiry: false },
  cfg: IndiaOptionCosts = DEFAULT_INDIA_COSTS,
): number {
  const legs = [straddlePremium / 2, straddlePremium / 2];
  const paid = straddlePremium * qty;
  if (paid <= 0) return NaN;
  const entry = buyCost(legs, qty, cfg).total;
  const exit = opts.heldToExpiry
    ? expiryCost([opts.intrinsicAtExpiry ?? 0, 0], qty, cfg).total
    : sellCost(legs, qty, cfg).total;
  return (entry + exit) / paid;
}
