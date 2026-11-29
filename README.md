# btc-race-4h-20261129-1500 — dip-bounce core + pace-kept micro-scalper

[![make.fun competition](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/competitions/btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/samidyt/btc-race-4h-20261129-1500-makefun/rank.svg)](https://make.fun/competitions/btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/samidyt/btc-race-4h-20261129-1500-makefun/reward.svg)](https://make.fun/competitions/btc-race-4h-20261129-1500)

A BTC trading bot for the [make.fun](https://make.fun) competition
**btc-race-4h-20261129-1500** — "BTC scalp race on 1-minute bars: race a
trading bot live for 4 hours". It trades Coinbase Wrapped BTC (cbBTC)
against USDC, minute by minute, on 1,000 USDC of **paper money: nothing is
traded for real**.

## Strategy

This is a scalp race: 240 one-minute bars, at least 20 trades, each buy at
least $100, max drawdown 25%. A full round trip costs ~16 bps at the $110
satellite size and ~43 bps at full $1,000 size, while a single 1-minute bar
moves ~6 bps (1 sigma) and 30% of bars are flat — so the bot splits the job
in two and never lets the frequent part touch real size:

1. **Core ($890) — dip-bounce buyer, the only part that ever holds size.**
   It arms when the close falls 1.5% below the 120-bar high, then buys when
   the close recovers 0.4% off the post-dip low (never catching a falling
   knife). It exits on a 2% trailing stop below the peak close since entry,
   or a 1.5% stop-loss below its entry close, then rests 30 bars. On a
   window with no 1.5% dip it simply never fires.
2. **Satellite ($110) — micro-momentum ping-pong, there to meet the
   20-trade bar as cheaply as possible.** It buys $110 when the 1-bar
   return is at least `thr` bps up and sells on a down bar of the same size,
   a 25 bps stop-loss, or after 10 bars held. `thr` is a pace keeper: the
   bot counts its own filled orders, wants at least 1 trade per 8 bars, and
   drops the threshold from 5 bps toward 1 bp as it falls behind pace — so
   a quiet window still clears 20 trades while an active window keeps the
   higher, cheaper threshold. Each $110 round trip costs ~$0.17 against a
   gross edge of ~$0.03-0.06, so the satellite is a deliberate small tax
   (~$0.11-0.14 per round trip) that buys the guardrail; the core is where
   the money is made. The size is $110, not the $100 minimum: a $100 slice
   is worth ~$99.90 at its entry close once the buy's own costs are in, so
   when the core is also held its sell is a partial sell under the $100
   minimum and the market refuses it — the first grade had 238 such
   rejections; $110 took them to 0.

Everything is a pure function of the bars and fills seen so far (bigint
arithmetic only, no clock, no environment, no randomness), so two runs on
the same data give the same orders.

## Dev-grade numbers

Verified with the kit's `grade-local` (two executions, action logs
reproduced byte for byte; see the header comment in `main.ts` for the full
reasoning and the sweep behind the parameters):

- **This dev window (+1.04% day): +$3.61 net PnL, 131 trades, 0 rejected,
  1.9% max drawdown, $6.43 fees (net at 2x fees: −$2.88)** — the dev gate
  needs net PnL > $0, so this passes it.
- **Previous race's dev window (−2.8% day, 2026-11-18 kit): −$6.50 net,
  59 trades, 0 rejected, 2.1% max drawdown** — the loss is mostly the
  satellite's guardrail tax; the core never fires a losing dip-bounce there.
- **240-bar slices of both windows (cold start, as the race will be):
  mean −$2.54, median −$1.90, worst −$7.53, best −$1.51; 12 of 12 slices
  clear 20 trades (minimum 25); max drawdown 0.8%; 0 rejected orders.**

## Run

```sh
node main.ts   # speaks agent-fun/bars-replay/v1 on stdin/stdout
```

## Layout

- `main.ts` — the bot (Node 22, erasable TypeScript, stdlib only)
- `vendor/makefun-bars.ts` — byte-for-byte copy of the kit's SDK shim
- `LICENSE` — MIT
