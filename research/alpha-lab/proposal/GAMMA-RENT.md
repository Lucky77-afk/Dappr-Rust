# Research Proposal — Gamma Rent (GR-1)

**Nifty weekly ATM straddle buying, gated on the variance-delivery-to-rent ratio**

| | |
|---|---|
| **Strategy ID** | GR-1 |
| **Instrument** | NIFTY 50 weekly expiry options, ATM straddle, long premium |
| **Underlying series** | NIFTYBEES (Nippon India ETF Nifty 50 BeES), weekly, split-repaired |
| **Sample** | 2009-10-16 → 2026-08-28, 887 weekly bars |
| **Status** | Pre-registered before the backtest. Results in `../out/nifty-report.html`. |

---

## 1. Why option buying normally loses

Index options carry a variance risk premium: implied volatility exceeds
subsequently realised volatility most of the time, because sellers demand
payment for carrying gap risk. That premium is the seller's income and the
buyer's headwind. Systematically buying premium therefore has negative
expectancy — confirmed here: **buying an ATM weekly straddle every week for 17
years returns −3.7% per trade.**

Most retail Nifty option-buying systems are directional price-action rules —
supertrend, EMA crossovers, opening-range breakouts — bolted onto an option.
They fail not because the direction call is bad but because **nothing in them
asks what the option costs.** They buy the same instrument at 11% implied
volatility and at 22% implied volatility and treat the two as the same trade.

## 2. The reframing

An option buyer pays theta by the calendar and gets paid only for variance that
actually arrives. Since the premium is priced off implied volatility, the real
question is never "will Nifty move?" but:

> **Does the move DELIVERED exceed the RENT PAID for the right to it?**

Define, for an ATM straddle held to expiry:

```
rent      = straddle premium / spot          (the breakeven move)
delivery  = |S_expiry − S_entry| / spot      (the move actually delivered)
rentRatio = delivery / rent
```

`rentRatio > 1` means the trade paid for itself. This is the buyer's entire
P&L condition, expressed in one number, and it is *not* a price signal.

## 3. The central claim

Because premium scales with prevailing volatility, the buyer's edge depends on
the **ratio** of the coming move to current volatility, not on the move's
absolute size. These two orderings are opposite in Nifty, and that inversion is
the strategy:

| trailing 8-week vol | mean absolute next-week move | move ÷ trailing vol |
|---|---|---|
| bottom quintile | 1.32% — **smaller** | **1.21× — larger** |
| top quintile | 1.88% — larger | 0.65× — smaller |

A futures trader reads that table and buys volatility after violence. An option
buyer must read the right-hand column and buy after calm. **The absolute-move
view and the rent view give opposite instructions, and only one of them is the
option buyer's actual economics.**

## 4. Hypotheses

| | Hypothesis | Test | Falsified if |
|---|---|---|---|
| **H1** | The rent ratio falls monotonically as trailing volatility rises. | Bucket the sample by volatility percentile. | Ordering breaks. |
| **H2** | Gating on compressed volatility flips long-premium expectancy from negative to positive. | Gated vs ungated mean return on premium. | Gated expectancy ≤ 0. |
| **H3** | The edge is not available to an uninformed buyer. | Random-entry null at matched frequency. | p ≥ 0.05. |
| **H4** | The edge survives out of sample with frozen parameters. | Rolling walk-forward, single config. | OOS mean ≤ 0. |
| **H5** | The edge survives the implied-volatility floor that actually prevails. | Re-price with IV floored at the empirical India VIX floor. | Expectancy turns negative. |

**H5 is the hypothesis most likely to kill this**, and it is stated first so
that it cannot be quietly dropped later. Implied volatility does not fall as far
as realised volatility does — India VIX rarely prints below ~10-11 even when
realised volatility is 7-8. That floor bites hardest in exactly the compressed
regime the strategy targets.

## 5. Trading rules

**Entry** — at the close of the bar, using only trailing data:

```
RV        = stdev(weekly log returns, 8) × √52
RVpct     = percentile rank of RV within the trailing 104 weeks
enter if  RVpct ≤ 0.20
```

Buy one ATM straddle (call + put, strike = spot) on the nearest weekly expiry,
sized so that premium outlay is 2% of equity, rounded **down** to whole lots.

**Exit** — hold to expiry. Settlement value is the intrinsic value of the ITM
leg. No intraweek management: the weekly-bar sample cannot test it, so it is not
claimed.

**Stand aside** whenever `RVpct > 0.20`. This is most of the time — the strategy
trades roughly 11% of available weeks.

## 6. Pricing and cost model

Implied volatility is **modelled, not observed** — no India VIX series was
reachable for this study:

```
IV = max(ivFloor, ivMultiple × RV)      ivMultiple = 1.15, ivFloor = 0.10
```

Because IV is assumed, the headline output is deliberately **not** a P&L figure
but the **breakeven IV** — the level at which the edge disappears. That number
is checkable against live India VIX by anyone with a terminal.

Costs are the full NSE retail stack, and include the charge most backtests miss:
STT on an option left to expire in the money is levied on **intrinsic value**,
not premium, and a straddle held to expiry always has one ITM leg.

| Component | Rate |
|---|---|
| Brokerage | ₹20 flat per order (per leg, per side) |
| STT, sell side | 0.10% of premium |
| STT, exercise | 0.125% of intrinsic |
| Exchange transaction | 0.035% of premium |
| SEBI turnover | 0.0001% |
| GST | 18% on brokerage + exchange + SEBI |
| Stamp duty | 0.003% of premium, buy side |
| Slippage | 0.5% of premium per side |

Rates change; all are parameters, not constants.

## 7. Go / No-Go gates

Fixed before the run. All ten for a **GO**, seven or more for a
**CONDITIONAL GO**.

| # | Gate | Threshold |
|---|---|---|
| 1 | Positive expectancy in the gated regime | mean return on premium > 0 |
| 2 | Edge significant | t > 2 |
| 3 | Gate flips the sign vs buying every week | ungated < 0 < gated |
| 4 | Rent ratio monotonic in volatility | holds across all five buckets |
| 5 | Out-of-sample expectancy positive | walk-forward OOS mean > 0 |
| 6 | Majority of OOS folds positive | ≥ 60% |
| 7 | Beats a random-entry buyer | p < 0.05 |
| 8 | Breakeven IV comfortably above typical | > 1.30× trailing RV |
| 9 | Survives a realistic 12% IV floor | expectancy > 0 |
| 10 | Survives 4× slippage | expectancy > 0 |

## 8. Known limitations, stated in advance

- **The underlying is an ETF proxy**, not the index. NIFTYBEES tracks Nifty 50
  closely but has its own liquidity and one 1:10 split (2019-12-20) that had to
  be repaired manually — Alpha Vantage's adjusted close does not apply it.
- **Weekly bars.** This models a straddle bought at one weekly close and settled
  at the next. Real weekly expiries fall on a specific weekday that has changed
  more than once; nothing here can test intraweek entry timing or management.
- **Implied volatility is assumed.** This is the largest single caveat and the
  reason the breakeven-IV curve, not the P&L, is the deliverable.
- **No option chain.** Real bid-ask, strike granularity and the volatility smile
  are approximated by a flat slippage assumption on a Black-Scholes price.
- **Term structure ignored.** India VIX is a 30-day measure; a 7-day option
  trades on its own point of the curve, usually not at the same level.

---

*Research output, not investment advice. Options carry unlimited-loss potential
for sellers and total-loss potential for buyers.*
