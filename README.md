# makefun-solana-hourly

[![make.fun · u-anhtan7d123-hourly-solana-trading-3554cf3e](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/Hanztzy7/makefun-solana-hourly/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/Hanztzy7/makefun-solana-hourly/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)

Deterministic TypeScript trading bot for the make.fun Hourly Solana Trading
Bot Challenge (Dec 23): hourly bars for FARTCOIN, JITOSOL, POPCAT, RAY, SOL,
WETH and WIF, long only, ranked by Net PnL against buy-and-hold.

## Strategy

Cross-sectional momentum with a breadth gate. Every 12 bars the bot ranks the
universe by trailing 12-bar return and holds, at ~24.5% of equity each (just
under the 25% weight cap), up to four symbols whose 12-bar return clears +1%.
Gross exposure scales with breadth: four qualifiers ≈ fully invested, none =
all cash, which is how it aims to beat equal-weight buy-and-hold in both
rising and falling 72-hour windows. Held symbols survive while ranked top-5
with a positive return (hysteresis against churn), any position 5% under cost
is stopped out on the hour, buys that need sell proceeds are topped up on the
next batch, and small probe buys guarantee the 8-trade guardrail if fills run
short. No randomness, clock, network, or secrets: two runs produce identical
action logs.

## Run

The grader runs `node main.ts` (Node 22.18+ runs the TypeScript directly);
`vendor/makefun-bars.ts` is the vendored make.fun bars SDK speaking the
`agent-fun/bars-replay/v1` line protocol on stdin/stdout.

## Local result (dev window, kit grade-local)

Net PnL +$55.76 on $10,000 over the 136-bar dev window (23 trades, max
drawdown 2.8%), versus buy-and-hold at −$869.34 — a +$925 margin. Past dev
performance does not predict the sealed final window.

## License

MIT — see [LICENSE](LICENSE).
