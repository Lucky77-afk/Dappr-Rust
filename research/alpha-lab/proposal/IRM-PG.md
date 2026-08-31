# Research Proposal — IRM-PG

**Idiosyncratic Residual Momentum with Participation Gating**

| | |
|---|---|
| **Strategy ID** | IRM-PG |
| **Universe** | High-beta crypto majors vs. a BTC risk factor. Design asset: SOL/USD. |
| **Frequency** | Daily bars, signal on close, execution at next open |
| **Venue assumption** | Perpetual swap or spot on a top-tier venue |
| **Status** | Pre-registered before any backtest was run. Results in `../out/report.html`. |

---

## 1. The inefficiency

Crypto altcoins do not trade as independent assets. They trade as levered
expressions of Bitcoin. Empirically, on the design sample, a rolling 60-day
regression of SOL daily log returns on BTC daily log returns gives a mean
beta of **1.26** and a mean R² of **0.48** — roughly half of SOL's daily
variance is just Bitcoin, amplified.

This creates a specific, exploitable measurement problem:

> Every conventional momentum indicator — RSI, MACD, moving-average crossovers,
> opening-range breakouts — is computed on the **raw** price series. On an
> altcoin, that series is dominated by the beta term. So these indicators
> mostly measure *Bitcoin's* momentum wearing an altcoin's ticker.

The information an altcoin trader actually wants is the **residual**: the part
of today's move that Bitcoin does *not* explain. That is where protocol news,
ecosystem rotation, listings, unlocks, and genuine asset-specific flow live.
It is small relative to the beta term, which is exactly why it is under-priced
by indicators that never separate the two.

The claimed inefficiency is therefore **a signal-extraction failure, not a
behavioural one** — the crowd is measuring a noisy proxy of the thing that
matters, so the residual stays informative longer than it should.

## 2. Decomposition

For each bar *t*, over a trailing window of *W* bars, estimate by OLS:

```
r_alt,t = α_t + β_t · r_btc,t + ε_t
```

- `β_t` — the asset's current sensitivity to the market factor
- `ε_t` — the **idiosyncratic return**, the residual of interest

All three estimates use data up to and including bar *t* only.

### Feature 1 — Residual Strength Score (RSS)

Accumulate residuals over a horizon *K*, then standardise over a window *Z*:

```
RSS_t = zscore( Σ_{i=t-K+1}^{t} ε_i ,  window = Z )
```

RSS is beta-neutral momentum. A high RSS means the asset has been
outperforming what its Bitcoin exposure alone would predict.

### Feature 2 — Participation Ratio (PAR)

```
PAR_t = zscore( ln(volume_t), window = Z )
```

Log volume, standardised against its own recent history. Log tames the fat
right tail so one blow-off bar cannot dominate.

### Feature 3 — Regime guards

- `betaInstability` — rolling stdev of β. When β itself is thrashing, ε is
  model *error*, not alpha, and must not be traded.
- `volPercentile` — rolling percentile of realised volatility. Liquidation
  cascades break the linear factor assumption entirely.

## 3. Hypotheses

The strategy's novelty is not RSS or PAR individually. It is the claim that
**PAR determines the sign of the trade taken on RSS.** The same residual
reading is a buy or a sell depending on who is behind it.

| | Hypothesis | Prediction | Test |
|---|---|---|---|
| **H1** | Residual momentum carries information that raw momentum does not. | Replacing ε with the raw return destroys the edge. | Ablation: `useResidual = false`. |
| **H2** | A strong residual move on **light** participation is thin-book noise and **mean-reverts**. | Fading it is profitable. | Mean return of reversion-mode trades > 0, t > 2. |
| **H3** | A strong residual move on **heavy** participation is informed rotation and **continues**. | Following it is profitable. | Mean return of continuation-mode trades > 0, t > 2. |
| **H4** | The gate adds value beyond direction alone. | Removing the PAR gate lowers Sharpe. | Ablation: gate disabled. |
| **H5** | The mechanism is a property of high-beta alts, not of SOL. | The frozen config is profitable OOS on other alts. | Cross-asset test on ETH, AVAX — no refitting. |

**H2 and H3 are the strategy.** If both hold, no single-feature momentum or
mean-reversion system can express the rule, because the two regimes demand
opposite trades on identical price action.

## 4. Trading rules

Let `θ = rssEntry`, `φ_hi = parHigh`, `φ_lo = parLow`.

**Entry** (evaluated on the close of bar *t*, filled at the open of *t+1*):

```
if |RSS_t| < θ                        -> flat        (no conviction)
if volPercentile_t > 0.95             -> flat        (crash regime)
if betaInstabilityPct_t > 0.90        -> flat        (model unreliable)

if PAR_t >= φ_hi   -> trade WITH sign(RSS_t)        [continuation / H3]
if PAR_t <= φ_lo   -> trade AGAINST sign(RSS_t)     [reversion   / H2]
otherwise          -> flat                          (uninformative)
```

**Exit** — whichever comes first:

| Exit | Rule |
|---|---|
| Stop | `atrStop × ATR(14)` from entry; gap-through fills at the open |
| Trail | `atrTrail × ATR(14)` from the close, armed only once better than the stop |
| Signal decay | `|RSS| < rssExit` |
| Reversal | Signal flips sign |
| Time | `maxHoldBars` |

**Sizing** — volatility-targeted, so a 2021 trade and a 2025 trade are
economically comparable:

```
qty = (equity × riskPerTrade) / (atrStop × ATR)   capped at maxLeverage × equity / price
```

## 5. A-priori parameters

Chosen from reasoning, not from fitting, and **frozen before validation**:

| Parameter | Value | Why this value |
|---|---|---|
| `betaWindow` | 60 | A quarter of trading; long enough for a stable β, short enough to track regime shifts. |
| `residHorizon` | 5 | One week of residual accumulation. |
| `zWindow` | 90 | A quarter for standardisation — a full crypto "season". |
| `rssEntry` | 1.0 | One sigma. The round number, not an optimised one. |
| `rssExit` | 0.25 | Exit when conviction is essentially gone. |
| `parHigh` / `parLow` | +0.5 / −0.25 | Asymmetric: heavy volume is rarer than light volume in a right-skewed distribution. |
| `atrStop` / `atrTrail` | 2.5 / 4.0 | Standard risk multiples. |
| `maxHoldBars` | 15 | Three weeks; residual signals are not multi-month. |

## 6. Cost model

| Component | Value | Basis |
|---|---|---|
| Exchange fee | 6 bps/side | Taker on a major venue |
| Slippage | 4 bps/side | Conservative for liquid SOL size |
| Funding | 1000 bps/yr | ~10%/yr perp funding drag on open notional |

**Round trip ≈ 20 bps.** Stressed to 4× in the cost-sensitivity table.

## 7. Validation protocol — fixed before results were seen

1. **In-sample reference** on the full history, for hypothesis testing only.
2. **Ablation study** — disable one mechanism at a time (H1, H4).
3. **Parameter sweep** — 192 configs; report the *plateau*, never the peak.
   Each point is scored by its neighbourhood mean.
4. **Walk-forward, two arms**, 365-bar train / 90-bar test, rolling:
   - **Arm A (adaptive)** — re-select parameters from the grid every fold.
   - **Arm B (frozen)** — one a-priori config, never refitted.
   The gap between them measures the cost of the optimisation itself.
5. **Monte Carlo** — trade-order bootstrap and stationary block bootstrap.
6. **Shuffled-signal null** — replace the entry decision with a random one at
   the same trade frequency, keeping market, costs, sizing and exits identical.
   Yields a permutation p-value.
7. **Cross-asset** — the frozen config, unchanged, on ETH and AVAX (H5).
8. **Deflated Sharpe** — discount the result for the 192 configs tested.

## 8. Go / No-Go gates

All nine must pass for a **GO**. Six or more for a **CONDITIONAL GO**.
Anything less is a **NO-GO**. These thresholds were set before the run.

| # | Gate | Threshold |
|---|---|---|
| 1 | Out-of-sample Sharpe | > 0.75 |
| 2 | IS → OOS efficiency | > 50% |
| 3 | Folds profitable | ≥ 60% |
| 4 | Beats random-signal null | p < 0.05 |
| 5 | Deflated Sharpe | > 0.90 |
| 6 | Parameter plateau positive | > 60% of grid |
| 7 | P(drawdown > 25%) | < 10% |
| 8 | Generalises across assets | ≥ 2 of 3 positive OOS |
| 9 | Survives 2× cost shock | Sharpe > 0 |

## 9. What would falsify this

Stated in advance so the result cannot be rationalised after the fact:

- **H1 fails** → the factor decomposition adds nothing; the whole premise is dead.
- **Both H2 and H3 fail** → the participation gate is noise; abandon.
- **Arm B (frozen) ≈ 0 OOS Sharpe** → there is no edge, only in-sample fitting.
- **H5 fails** → whatever was found is a property of one asset's price history,
  not a mechanism. Not deployable, because there is no reason to expect it to
  persist.

---

*Pre-registered. Results, including the hypotheses that were rejected, are in
`../out/report.html` and reproducible with `npm run alpha:research`.*
