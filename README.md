# TokenScope

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/arief114/tokenscope/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/arief114/tokenscope/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

TokenScope is a pre-token launch radar: it ranks the 226 protocols in a frozen DefiLlama snapshot (14 November 2026) that record no token — the whole 40-protocol watchlist plus every rankable protocol below the $50M floor — by an implied launch value, and gives each one a concrete farm plan.

## The model (radar-2)

Implied value = TVL × comparable multiple × growth × runway × breadth.

- **Comparable multiple**: the median market-cap-to-TVL ratio of the live-token protocols in the same category (three or more of them), else the median across all live-token protocols (0.1689 here), clamped to 0.05–1.50. It is computed from the snapshot itself, never written in by hand.
- **Growth**: 1 + 0.5 × clamp(7-day TVL change, −50%, +100%) ÷ 100.
- **Runway**: 0.70 + 0.30 × min(age in days, 730) ÷ 730; unknown age counts as 180 days.
- **Breadth**: 1 + 0.02 × min(chains − 1, 5).

No protocol name is ever special-cased. "Records no token" is what the snapshot says, not proof a protocol has none.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <kit>/input/snapshot.json
```

`main.ts` (Node 22, standard library only) reads the snapshot, scores the board, writes `board.json` and `data.js`, copies `dashboard/` and `screenshots/`, and writes `dossier.json`. Then open `out/dashboard/index.html` in a browser — no build step, no network requests: the page is static files plus the data script beside it.

## Hand it in

The dashboard is a static page with a ranked board (search, category/chain filters, sorting, watchlist toggle), a detail view for every protocol with its four model factors and five farm steps, an already-trading view kept separate at the market's own values, and the model stated in full.

---

<sub>Entered on [make.fun](https://make.fun/?ref=eager-robin-72&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
