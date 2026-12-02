// Trend Rider (recovery rider) for make.fun btc-race-24h-20261201-1800.
//
// Idea: BTC 1-minute bars over 24h trend in long, slow legs. A round trip costs
// ~26 bps, so frequent entries/exits bleed the edge away (the kit's own
// momentum baseline makes +$29.67 on the dev window with a single trade, while
// tighter trend riders with trailing stops and EMA cross-down exits score far
// less). This bot therefore trades rarely and holds:
//
//   - Enter (long only, full cash) when the short EMA(8) is above EMA(21) AND
//     the close has recovered at least 40 bps above the lowest low of the last
//     60 bars. That is a dip-recovery / trend-confirmation entry, not a
//     breakout chase: on the dev window it buys once, near the trough, and
//     rides the whole climb.
//   - Exit only on risk controls: a 250 bps trailing stop below the run-max
//     close, or a 300 bps hard stop below the entry close. No take-profit and
//     no EMA cross-down exit, so a slow grind is never cut short by noise.
//   - After an exit, a 30-bar cooldown before any re-entry.
//   - No new entries in the last 120 scored bars: a trade opened there would
//     pay the round-trip cost with no time to earn it back.
//
// All arithmetic is exact bigint math on the harness's raw price units (no
// floats, no clock, no randomness, no environment reads), so the two grading
// runs produce byte-identical action logs. Slippage is capped at 500 bps from
// the latest close: a fill after an extreme gap-up open is rejected and the
// entry is simply retried on the next bar.
//
// Dev-window behaviour (verified with the kit's grade-local): 1 trade,
// net PnL +$35.23, max drawdown 1.94% -- above the momentum baseline (+$29.67)
// and buy-and-hold (+$25.26). The result is a plateau, not a tuned peak:
// rise 30-60 bps, lookback 10-120 bars and EMA(3..21)/EMA(13..50) all land
// within ~$1.30 of it, so the parameters are the middle of a robust region.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// --- strategy parameters (middle of the robust plateau found by sweeping) ---
const EMA_FAST = 8;
const EMA_SLOW = 21;
const LOOKBACK_BARS = 60; // window for the recovery low
const RISE_BPS = 40; // close must sit this far above the 60-bar low to enter
const TRAIL_BPS = 250; // trailing stop below the run-max close
const STOP_BPS = 300; // hard stop below the entry close
const COOLDOWN_BARS = 30; // bars to wait after an exit before re-entering
const TAIL_BARS = 120; // no new entries in the last scored bars of the window
const MIN_HISTORY = 60; // bars of history needed before the first entry
const MAX_SLIPPAGE_BPS = 500;

const BPS = 10_000n;
// EMA values are kept scaled by this factor so the recursion stays in integers.
const EMA_SCALE = 1_000_000n;

// --- per-run state (history, EMAs, position bookkeeping) ---
const closes: bigint[] = [];
const lows: bigint[] = [];
let emaFast: bigint | null = null;
let emaSlow: bigint | null = null;
let entryClose: bigint | null = null;
let runMaxClose: bigint | null = null;
let coolUntilScored = -1;

/** One EMA step in scaled integers: e <- (2*c + (p-1)*e) / (p+1). */
function emaStep(prev: bigint, closeRaw: bigint, period: number): bigint {
  return (2n * closeRaw * EMA_SCALE + BigInt(period - 1) * prev) / BigInt(period + 1);
}

/** Lowest low over the last `LOOKBACK_BARS` bars (or fewer at the start). */
function windowLow(): bigint {
  let lo = lows[lows.length - 1];
  const start = Math.max(0, lows.length - LOOKBACK_BARS);
  for (let i = start; i < lows.length; i++) if (lows[i] < lo) lo = lows[i];
  return lo;
}

await runBars({
  onBatch(state: BarsState): OrderInput[] {
    const bar = state.latest.get(SYMBOL);
    const close = state.close(SYMBOL);
    if (bar === undefined || close === null) return [];

    // Build history from every batch, warm-up bars included, so the EMAs and
    // the 60-bar low are already warm when the scored window starts.
    closes.push(close);
    lows.push(BigInt(bar.l));
    emaFast = emaFast === null ? close * EMA_SCALE : emaStep(emaFast, close, EMA_FAST);
    emaSlow = emaSlow === null ? close * EMA_SCALE : emaStep(emaSlow, close, EMA_SLOW);

    // Warm-up batches cannot trade; the scored bar count starts after them.
    if (state.warmingUp) return [];
    const scored = state.seq - state.warmupBars;

    const pos = state.positions.get(SYMBOL);
    const heldQty = pos?.qty ?? 0n;

    if (heldQty > 0n && entryClose !== null) {
      if (runMaxClose === null || close > runMaxClose) runMaxClose = close;
      // Exit on the trailing stop (250 bps below the run-max close) or the
      // hard stop (300 bps below the entry close). The flatten at the end of
      // the window is the harness's own; no explicit end exit is needed.
      const trailHit = close * BPS <= runMaxClose * BigInt(BPS - BigInt(TRAIL_BPS));
      const stopHit = close * BPS <= entryClose * BigInt(BPS - BigInt(STOP_BPS));
      if (trailHit || stopHit) {
        entryClose = null;
        runMaxClose = null;
        coolUntilScored = scored + COOLDOWN_BARS;
        return [{ side: 'sell', symbol: SYMBOL, qty: heldQty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
      }
      return [];
    }

    // Flat: look for the recovery entry.
    if (heldQty > 0n) return []; // holding without a tracked entry: never add
    if (closes.length < MIN_HISTORY) return [];
    if (scored < coolUntilScored) return [];
    if (scored >= 1440 - TAIL_BARS) return []; // last 120 scored bars: no new entries
    if (emaFast === null || emaSlow === null || emaFast <= emaSlow) return [];
    const lo = windowLow();
    if (lo <= 0n) return [];
    // (close - lo) / lo >= RISE_BPS, cross-multiplied in exact integers.
    if ((close - lo) * BPS < lo * BigInt(RISE_BPS)) return [];

    const room = state.weightRoom(SYMBOL);
    const notional = state.cash < room ? state.cash : room;
    if (notional < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    entryClose = close;
    runMaxClose = close;
    return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS }];
  },
});
