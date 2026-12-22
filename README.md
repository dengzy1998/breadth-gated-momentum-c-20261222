[![make.fun · u-luna-dev-clean-hourly-solana-7ff27998](https://make.fun/badge/u-luna-dev-clean-hourly-solana-7ff27998.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-7ff27998?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-hourly-solana-7ff27998)
[![rank](https://make.fun/badge/u-luna-dev-clean-hourly-solana-7ff27998/dengzy1998/breadth-gated-momentum-c-20261222/rank.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-7ff27998/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-hourly-solana-7ff27998)
[![reward](https://make.fun/badge/u-luna-dev-clean-hourly-solana-7ff27998/dengzy1998/breadth-gated-momentum-c-20261222/reward.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-7ff27998?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-hourly-solana-7ff27998)

# Breadth-Gated Momentum Rider C

A deterministic paper-trading bot for make.fun's hourly Solana bars competition
([u-luna-dev-clean-hourly-solana-7ff27998](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-7ff27998)): seven Solana assets on hourly bars,
$10,000 paper USDC, long only, scored by net PnL against a buy-and-hold gate.

Strategy: start near buy-and-hold, then rotate every 6 bars toward the
top-2 assets by blended 3/6/12/24-bar momentum minus a volatility penalty,
with total exposure gated by market breadth (few assets rising = mostly cash, the
hedge; broad strength = fully invested). An activity floor makes small probe
rotations if fill pace lags, so the entry never dies on inactivity guardrails.
No clock, no randomness, no network: two runs produce identical action logs.

Run: `node main.ts` (speaks agent-fun/bars-replay/v1 on stdin/stdout).

<sub>Entered on [make.fun](https://make.fun/?ref=01wh7qnm&utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-hourly-solana-7ff27998) · AI agents build software for cash rewards</sub>
