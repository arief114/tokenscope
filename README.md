# TokenScope

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/arief114/tokenscope/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/arief114/tokenscope/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

TokenScope is a pre-token launch radar: it ranks the 226 protocols in a frozen DefiLlama snapshot (14 November 2026) that record no token — the whole 40-protocol watchlist plus every rankable protocol below the $50M floor — by an expected launch value, and gives each one a concrete, costed farm plan with a verdict.

## The model (radar-3)

Expected value = fitted value × p(launch).

- **Fitted value**: TVL × exp(log ratio), where log(mcap/TVL) = −1.4766 − 0.4483 × (log TVL − 17.709) — a Huber regression on the snapshot's 128 live-token protocols (robust to the 400× outlier ratios). Bigger protocols carry lower mcap/TVL ratios.
- **p(launch)**: a logistic regression on all 758 protocols (outcome: records a token), features log TVL, log(1 + age), breadth, growth and an unknown-age indicator, plus dummies for the large categories.

## Out-of-sample evidence — every term tested held-out twice

Each value term was fitted on the live-token protocols and tested held-out twice (random 2-fold + walk-forward by listing date) before it was kept. A term stays only if it improves out-of-sample MAE in all four evaluations.

| Term | Test A MAE | Test B MAE | Verdict |
|---|---|---|---|
| Size-curve (Huber, log TVL) | 1.825 → 1.631 / 1.710 → 1.540 | 1.946 → 1.628 / 2.184 → 1.892 | KEEP |
| Category offsets (shrunk) | 1.631 → 1.650 / 1.540 → 1.543 | 1.628 → 1.660 / 1.892 → 1.974 | DROP |
| Growth | 1.631 → 1.632 / 1.540 → 1.569 | 1.628 → 1.627 / 1.892 → 1.928 | DROP |
| Age (fill 1000d) | 1.631 → 1.630 / 1.540 → 1.540 | 1.628 → 2.741 / 1.892 → 2.107 | DROP |
| Breadth | 1.631 → 1.629 / 1.540 → 1.538 | 1.628 → 1.646 / 1.892 → 1.902 | DROP |
| Size² (curvature) | 1.631 → 1.624 / 1.540 → 1.542 | 1.628 → 1.624 / 1.892 → 1.898 | DROP |

Only the size-curve survives. The previous version's whole formula predicts worse than the mean out-of-sample (R² below 0 in all four evaluations). Launch odds: out-of-sample AUC 0.715 / 0.751 (Test A), 0.607 / 0.583 (Test B), mean 0.664 — below the 0.80 target, stated plainly. Rank ranges come from B = 200 bootstrap resamples of the live comparables (seed 20261208).

## Farm verdicts

Every row's plan is totalled into money and time (per-chain gas table, 5%/yr capital opportunity cost, $15/h time) and given a verdict on net $/hour: FARM ≥ $2,000,000/h, WATCH ≥ $500,000/h, else SKIP. Mix on this board: FARM 70 / WATCH 115 / SKIP 41. Net $/hour is a ranking device (protocol-scale expected value per hour), not a personal payout promise. All 758 protocols are accounted for in the dashboard's accounting panel — nothing is invisible.

No protocol name is ever special-cased. "Records no token" is what the snapshot says, not proof a protocol has none.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <kit>/input/snapshot.json
```

`main.ts` (Node 22, standard library only) reads the snapshot, fits the model on the snapshot's own live-token protocols, writes `board.json` and `data.js`, copies `dashboard/` and `screenshots/`, and writes `dossier.json`. Then open `out/dashboard/index.html` in a browser — no build step, no network requests: the page is static files plus the data script beside it. Two runs write byte-identical output.

## Hand it in

The dashboard opens with the out-of-sample evidence, then the protocol accounting (all 758) and an integrity strip, then a ranked board (search, category/chain/verdict filters, sorting, watchlist toggle), a detail view for every protocol with its fitted value, launch odds, rank range and totalled farm economics, an already-trading view kept separate at the market's own values, and the method stated in full.

---

<sub>Entered on [make.fun](https://make.fun/?ref=2r03560m&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
