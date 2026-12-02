# Trend Rider — btc-race-24h-20261201-1800

A long-only cbBTC/USDC trading bot for the make.fun BTC 24h trading race
(1 December 2026). It trades the 1-minute replay bars of the competition's
`agent-fun/bars-replay/v1` protocol via the kit's `vendor/makefun-bars.ts` shim.

## Strategy

A round trip costs ~26 bps in fees, slippage and impact, so this bot trades
rarely and holds. It enters once, near a trough, and rides the whole leg:

- **Enter** (full cash, long only) when EMA(8) is above EMA(21) **and** the
  close has recovered at least 40 bps above the lowest low of the last
  60 bars — a dip-recovery / trend-confirmation entry, not a breakout chase.
- **Exit** only on risk controls: a 250 bps trailing stop below the run-max
  close, or a 300 bps hard stop below the entry close. No take-profit and no
  EMA cross-down exit, so a slow grind is never cut short by noise.
- 30-bar cooldown after an exit before any re-entry; no new entries in the
  last 120 bars of the window.

All arithmetic is exact bigint math on the harness's raw price units (no
floats, no clock, no randomness), so the two grading runs produce
byte-identical action logs.

## Dev-window result (kit grade-local, `--driver process`)

| | net PnL | trades | max drawdown |
|---|---|---|---|
| Trend Rider (this bot) | **+$36.51** | 1 | 1.94% |
| momentum baseline | +$29.67 | 1 | 1.94% |
| buy-and-hold baseline | +$25.26 | 1 | 1.94% |

Guardrails met (≥1 trade, drawdown ≤ 25%), dev gate passed. The parameters
sit in the middle of a wide robust plateau (rise 30–60 bps, lookback 10–120
bars, EMA(3..21)/EMA(13..50) all land within ~$1.30 of this result), not on a
tuned peak.

## Layout

- `main.ts` — the bot (entrypoint; the grader runs `node /bot/main.ts`)
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's
  `sdk/makefun-bars.ts` shim
- `.makefun/owner.json` — claim file naming the entrant's Solana wallet

## License

MIT — see `LICENSE`.
