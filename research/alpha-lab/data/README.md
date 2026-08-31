# Data

| File | Series | Bars | Range |
|---|---|---|---|
| `NIFTY_1w.csv` | NIFTYBEES weekly, split-repaired | 887 | 2009-10-16 → 2026-08-28 |
| `SOLUSD_1d.csv` | SOL/USD daily | 2,336 | 2020-04-09 → 2026-08-31 |
| `BTCUSD_1d.csv` | BTC/USD daily | 5,890 | 2010-07-17 → 2026-08-31 |
| `ETHUSD_1d.csv` | ETH/USD daily | 4,042 | 2015-08-08 → 2026-08-31 |
| `AVAXUSD_1d.csv` | AVAX/USD daily | 2,169 | 2020-09-23 → 2026-08-31 |

All files use the header `date,open,high,low,close,volume`, ascending by date,
de-duplicated. Source: Alpha Vantage. Refresh with `npm run fetch`.

## The Nifty series needs a manual repair — read this before trusting it

`NIFTY_1w.csv` is **NIFTYBEES** (Nippon India ETF Nifty 50 BeES), a Nifty 50
tracking ETF, used as the underlying proxy because no Nifty 50 index series was
available. Two things to know:

**1. Alpha Vantage does not apply the split for this BSE symbol.** Its
`adjusted close` is byte-identical to its raw `close`. NIFTYBEES had a **1:10
split on 2019-12-20**, which appears in the raw series as a single −89.8% weekly
move. Left uncorrected it puts annualised volatility at **57%** — about four
times Nifty's true level — and makes every return-based result meaningless.

The repair applied here multiplies all OHLC values **before 2019-12-20 by 0.1**.
To verify it worked, check these three properties of the repaired file:

| Property | Expected | Why it confirms the repair |
|---|---|---|
| Annualised volatility | **15.0%** | Nifty's long-run level; 57% means unrepaired |
| Largest weekly move | **13.0%** | a residual split shows up as >50% |
| Total return over sample | **5.39×** (10.4% CAGR) | tracks Nifty 50 plus distributions |

The test suite enforces the second of these: `tests/options.test.ts` fails if any
weekly move exceeds 50%.

**2. It is an ETF, not the index.** NIFTYBEES tracks Nifty 50 closely but has its
own liquidity, its own bid-ask, and occasional distributions. For volatility and
return-distribution work — which is all this study uses it for — the difference is
immaterial. For anything strike-level or intraday, get the index itself.

## What is missing

**India VIX.** No implied-volatility series for Indian markets was obtainable, so
the Gamma Rent study models implied vol rather than observing it, and reports a
breakeven instead of a P&L. Supplying a real India VIX history is the single
change that would most improve that study — see its report, section 05.
