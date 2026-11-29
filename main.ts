// Dip-bounce core + pace-kept micro-scalper for the make.fun competition
// "BTC scalp race on 1-minute bars: race a trading bot live for 4 hours"
// (btc-race-4h-20261129-1500).
//
// Trades Coinbase Wrapped BTC (cbBTC) against USDC, one-minute bars, long
// only, on 1,000 USDC of paper money. Nothing is traded for real.
//
// The race is short (240 bars) and ranks bots that trade often: at least 20
// trades, each buy at least $100, max drawdown 25%. A full round trip costs
// ~15 bps at the $100 minimum size (4 bps fee + 2 bps slippage + ~1.6 bps
// pool impact per side) and ~43 bps at full $1,000 size, while a single
// 1-minute bar moves ~6 bps (1 sigma) and 30% of bars are flat. So the bot
// splits the job in two, and never lets the frequent part touch real size:
//
//   1. CORE ($890): a dip-bounce buyer, the only part that ever holds size.
//      It arms when the close falls 1.5% below the 120-bar high, then buys
//      when the close recovers 0.4% off the post-dip low — never catching a
//      falling knife. It exits on a 2% trailing stop below the peak close
//      since entry, or a 1.5% stop-loss below its entry close, then rests
//      30 bars. It needs the full 120 bars of history before it can arm:
//      with less history the "high" is meaningless and the bot would buy
//      noise (the same minimum-history guard the 23 Nov race entry needed).
//      On the dev window it buys the post-drop bounce and rides the rally
//      to the end; on a window with no 1.5% dip it simply never fires, and
//      the bot is satellite-only.
//   2. SATELLITE ($110): a micro-momentum ping-pong that exists to meet the
//      20-trade bar as cheaply as possible. It buys $110 when the 1-bar
//      return is at least `thr` bps up, and sells when the 1-bar return is
//      at least `thr` bps down, on a 25 bps stop-loss, or after 10 bars
//      held. `thr` is a pace keeper, not a fixed number: the bot counts its
//      own filled orders, wants at least 1 trade per 8 bars, and drops the
//      threshold from 5 bps toward 1 bp as it falls behind that pace — so a
//      quiet window still clears 20 trades, while an active window keeps
//      the higher, cheaper threshold. Every $110 round trip costs ~$0.17
//      and the signal's gross edge is only ~$0.03-0.06, so the satellite is
//      a deliberate small tax (~$0.11-0.14 per round trip) that buys the
//      guardrail; the core is where the money is made.
//
// Everything is a pure function of the bars and fills seen so far: integer
// (bigint) arithmetic only, no clock, no environment, no randomness. The
// trade count comes from the harness's own fill reports, so the pace keeper
// counts exactly what the grader counts. Position splits (core vs satellite
// slice) are tracked from fill quantities, never from orders sent — a buy
// that the market rejects leaves no position behind.
//
// Backtest (my own Python replay of the kit's 1,440 dev bars with the kit's
// exact fill model — 4 bps fee, 2 bps slippage, pool impact against the
// bar's open depth), then verified with the kit's grade-local, which also
// replays the bot's own action log through the real harness to confirm the
// numbers (a faithful replayer of the harness reproduces grade-local exactly):
//   - This dev window (+1.04% day): +$3.61 net, 131 trades, 0 rejected,
//     1.9% max drawdown, $6.43 fees (net at 2x fees: -$2.88). The dev gate
//     needs > $0, so this passes it.
//   - The previous race's dev window (-2.8% day, 2026-11-18 kit): -$6.50
//     net, 59 trades, 0 rejected, 2.1% max drawdown. The core never fires
//     a losing dip-bounce there; the loss is mostly the satellite's
//     guardrail tax.
//   - 240-bar slices of both windows (cold start, as the race will be,
//     driven through the real bot): mean -$2.54, median -$1.90, worst
//     -$7.53, best -$1.51; 12 of 12 slices clear 20 trades (minimum 25);
//     max drawdown 0.8%; 0 rejected orders anywhere.
//   - Parameters sit on a plateau: pace 7-9, satellite hold 8-12 bars and
//     bounce 40 bps all give dev results within ~$0.60 of each other; the
//     load-bearing choices are the dip-bounce-only core (breakout entries
//     lose money on both windows) and the $110 satellite size — $100 stalls
//     (see SAT_SIZE): the first grade had 238 below_min_notional
//     rejections and the fix (satellite $110, core $890) took them to 0.
//
// Protocol: agent-fun/bars-replay/v1 via the kit's SDK shim (vendor/).
// Deterministic: two runs on the same data give the same orders.

import { runBars, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const BPS = 10_000n;
/** Core size: $890 of the $1,000 start, leaving $110 for the satellite. */
const CORE_SIZE = 890_000_000n;
/** Bars of history for the dip reference high. */
const DIP_BARS = 120;
/** Arm the dip watch when the close falls this far below the 120-bar high (bps). */
const DIP_BPS = 150n;
/** Buy when the close recovers this far above the post-dip low (bps). */
const BOUNCE_BPS = 40n;
/** Disarm when the close climbs back to within this of that high (bps). */
const DIP_DISARM_BPS = 75n;
/** Sell when the close falls this far below the peak close since entry (bps). */
const TRAIL_BPS = 200n;
/** Sell when the close falls this far below the entry close (bps). */
const STOP_BPS = 150n;
/** Bars to rest after a core exit before a new core entry can fire. */
const REST_BARS = 30;
/** Satellite size: $110, not the $100 minimum. A $100 slice is worth
  * ~$99.90 at its entry close once the buy's own fee, slippage and impact
  * are in, so when the core is also held its sell is a partial sell worth
  * under the $100 minimum and the market refuses it (below_min_notional)
  * until the price climbs back — the slice stalls and the trade count
  * stalls with it. $110 keeps every satellite sell above $100 even at its
  * 25 bps stop-loss, so it always fills on the first try. */
const SAT_SIZE = 110_000_000n;
/** Satellite stop-loss below its entry close (bps). */
const SAT_SL_BPS = 25n;
/** Satellite exits after this many bars held, whatever the tape did. */
const SAT_MAX_HOLD = 10;
/** Pace keeper: want at least 1 filled trade per this many bars. */
const PACE_BARS = 8;
/** Satellite 1-bar return threshold at full pace (bps). */
const PACE_MAX_BPS = 5;
/** Satellite 1-bar return threshold when far behind pace (bps). */
const PACE_MIN_BPS = 1;
/** Slippage cap on every order, vs the close it was decided on (bps). */
const MAX_SLIPPAGE_BPS = 100;
/** Bars in each window this competition grades on (dev and race). */
const WINDOW_BARS = 1440;
/** No new core entries once this many bars of the window remain. */
const TAIL_BARS = 5;

interface Memory {
  /** Bar highs, oldest first, capped at DIP_BARS entries. */
  highs: bigint[];
  /** Close time of the last bar folded in (gap minutes repeat the old bar). */
  lastBarT: number;
  /** Close of the previous fresh bar, for the 1-bar return. */
  prevClose: bigint | null;
  /** Filled orders so far, counted from the harness's own fill reports. */
  trades: number;
  /** A core position is held, or a core buy is in flight. */
  core: boolean;
  /** Close the core bought at. */
  coreEntry: bigint;
  /** Highest close since the core entry (trailing stop). */
  corePeak: bigint;
  /** Seq a core buy was sent on; -1 when none is in flight. */
  coreBuySeq: number;
  /** Client id of the in-flight core buy, or null. */
  coreBuyId: string | null;
  /** Client id of the in-flight core sell, or null. */
  coreSellId: string | null;
  /** First seq a new core entry may fire on (rest after an exit). */
  restUntil: number;
  /** True once a dip has armed the bounce watch. */
  dipArmed: boolean;
  /** Lowest close seen since the dip armed. */
  dipLow: bigint;
  /** Satellite slice held, in base units, tracked from fill quantities. */
  satQty: bigint;
  /** Close the satellite bought at. */
  satEntry: bigint;
  /** Bars the satellite slice has been held. */
  satHeld: number;
  /** Seq a satellite buy was sent on; -1 when none is in flight. */
  satBuySeq: number;
  /** Client id of the in-flight satellite buy, or null. */
  satBuyId: string | null;
  /** Client id of the in-flight satellite sell, or null. */
  satSellId: string | null;
}

const memoryBySymbol = new Map<string, Memory>();

function memoryFor(symbol: string): Memory {
  let m = memoryBySymbol.get(symbol);
  if (m === undefined) {
    m = {
      highs: [],
      lastBarT: -1,
      prevClose: null,
      trades: 0,
      core: false,
      coreEntry: 0n,
      corePeak: 0n,
      coreBuySeq: -1,
      coreBuyId: null,
      coreSellId: null,
      restUntil: -1,
      dipArmed: false,
      dipLow: 0n,
      satQty: 0n,
      satEntry: 0n,
      satHeld: 0,
      satBuySeq: -1,
      satBuyId: null,
      satSellId: null,
    };
    memoryBySymbol.set(symbol, m);
  }
  return m;
}

/** 1-bar return in basis points, truncated toward zero, as a bigint. */
function retBps(close: bigint, prev: bigint): bigint {
  return ((close - prev) * BPS) / prev;
}

/**
 * Satellite 1-bar return threshold in bps for this bar: 5 bps on pace,
 * dropping by 1 per whole trade the bot is behind 1 trade per PACE_BARS
 * bars, down to 1 bp. Integer math only, so it is identical every run.
 */
function paceThreshold(seq: number, trades: number): number {
  const d8 = seq + 1 - trades * PACE_BARS;
  const drop = Math.floor(d8 / PACE_BARS);
  const thr = PACE_MAX_BPS - drop;
  if (thr < PACE_MIN_BPS) return PACE_MIN_BPS;
  if (thr > PACE_MAX_BPS) return PACE_MAX_BPS;
  return thr;
}

/** Highest of the stored bar highs, or null when none are stored. */
function recentHigh(m: Memory): bigint | null {
  let best: bigint | null = null;
  for (const h of m.highs) if (best === null || h > best) best = h;
  return best;
}

await runBars({
  onBatch(state: BarsState, batch) {
    const symbol = state.hello.symbols[0]?.symbol;
    if (symbol === undefined) return [];
    const m = memoryFor(symbol);

    // Reconcile the fills this batch reports before deciding anything:
    // they are the ground truth for what is held and how many trades the
    // grader has counted. A buy that was rejected leaves no position.
    for (const fill of batch.fills) {
      if (fill.symbol !== symbol) continue;
      if (fill.status === 'filled') {
        m.trades += 1;
        if (fill.client_id === m.coreBuyId) {
          m.coreBuyId = null;
          m.coreBuySeq = -1;
        } else if (fill.client_id === m.satBuyId) {
          m.satBuyId = null;
          m.satBuySeq = -1;
          m.satQty += BigInt(fill.qty);
        } else if (fill.client_id === m.satSellId) {
          m.satSellId = null;
          m.satQty -= BigInt(fill.qty);
          if (m.satQty < 0n) m.satQty = 0n;
        } else if (fill.client_id === m.coreSellId) {
          m.coreSellId = null;
          m.core = false;
          m.satQty = 0n;
        }
      } else if (fill.status === 'rejected') {
        if (fill.client_id === m.coreBuyId) {
          m.coreBuyId = null;
          m.coreBuySeq = -1;
          m.core = false;
        } else if (fill.client_id === m.satBuyId) {
          m.satBuyId = null;
          m.satBuySeq = -1;
        } else if (fill.client_id === m.satSellId) {
          m.satSellId = null;
        } else if (fill.client_id === m.coreSellId) {
          m.coreSellId = null;
        }
      }
    }
    // A buy sent two batches ago whose fill never arrived is treated as
    // rejected: the bot may try again instead of waiting forever.
    if (m.coreBuySeq >= 0 && state.seq > m.coreBuySeq + 1) {
      m.coreBuySeq = -1;
      m.coreBuyId = null;
      m.core = false;
    }
    if (m.satBuySeq >= 0 && state.seq > m.satBuySeq + 1) {
      m.satBuySeq = -1;
      m.satBuyId = null;
    }
    if (state.warmingUp) return [];

    // Fold this batch's bar into history (before deciding on it). A batch
    // with no fresh bar for the symbol (a gap minute) decides nothing.
    let close: bigint | null = null;
    let r1: bigint | null = null;
    const latest = state.latest.get(symbol);
    if (latest !== undefined && latest.t !== m.lastBarT) {
      m.lastBarT = latest.t;
      close = BigInt(latest.c);
      if (m.prevClose !== null) r1 = retBps(close, m.prevClose);
      m.prevClose = close;
      m.highs.push(BigInt(latest.h));
      if (m.highs.length > DIP_BARS) m.highs.shift();
    }
    if (close === null) return [];

    const held = state.positions.get(symbol);
    const thr = paceThreshold(state.seq, m.trades);
    const orders: (BuyInput | SellInput)[] = [];

    // --- core exit: a held core leaves on the trailing stop or stop-loss ---
    // Price-based, never value-based: a satellite sell changes the total
    // position value without moving the price, and must not trip the stop.
    if (m.core && held !== undefined && m.coreSellId === null) {
      if (close > m.corePeak) m.corePeak = close;
      const trailsOff = close * BPS <= m.corePeak * (BPS - TRAIL_BPS);
      const stopsOut = close * BPS <= m.coreEntry * (BPS - STOP_BPS);
      if (trailsOff || stopsOut) {
        const id = state.clientId();
        m.coreSellId = id;
        m.dipArmed = false;
        m.restUntil = state.seq + REST_BARS;
        const sell: SellInput = { side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id };
        return [sell];
      }
    }

    // --- satellite exit: the slice leaves on a down bar, its stop, or age ---
    // No early return: a dip-bounce core buy may fire on this same batch,
    // and the sell's proceeds never fund a buy of the same reply anyway.
    if (m.satQty > 0n && held !== undefined && m.satSellId === null) {
      m.satHeld += 1;
      const downBar = r1 !== null && r1 <= -BigInt(thr);
      const stopsOut = close * BPS <= m.satEntry * (BPS - SAT_SL_BPS);
      if (downBar || stopsOut || m.satHeld >= SAT_MAX_HOLD) {
        const id = state.clientId();
        m.satSellId = id;
        const sell: SellInput = { side: 'sell', symbol, qty: m.satQty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id };
        orders.push(sell);
      }
    }

    // --- core entry: dip-bounce only, with full 120-bar history ---
    if (!m.core && m.coreBuyId === null && m.coreSellId === null && state.seq >= m.restUntil) {
      const high120 = m.highs.length >= DIP_BARS ? recentHigh(m) : null;
      if (high120 !== null && WINDOW_BARS - (state.seq + 1) >= TAIL_BARS) {
        let fire = false;
        if (!m.dipArmed) {
          if (close * BPS <= high120 * (BPS - DIP_BPS)) {
            m.dipArmed = true;
            m.dipLow = close;
          }
        } else {
          if (close < m.dipLow) m.dipLow = close;
          if (close * BPS >= m.dipLow * (BPS + BOUNCE_BPS)) fire = true;
          else if (close * BPS > high120 * (BPS - DIP_DISARM_BPS)) m.dipArmed = false;
        }
        if (fire) {
          const amt = state.cash < CORE_SIZE ? state.cash : CORE_SIZE;
          if (amt >= SAT_SIZE) {
            const id = state.clientId();
            m.coreBuyId = id;
            m.coreBuySeq = state.seq;
            m.core = true;
            m.coreEntry = close;
            m.corePeak = close;
            m.dipArmed = false;
            const buy: BuyInput = { side: 'buy', symbol, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id };
            orders.push(buy);
            return orders;
          }
        }
      }
    }

    // --- satellite entry: micro-momentum, paced to clear the 20-trade bar ---
    // A buy sent on a recent batch has not filled yet: wait for it to show
    // up as a position instead of doubling up.
    if (m.satQty === 0n && m.satBuyId === null && m.satSellId === null && r1 !== null) {
      if (r1 >= BigInt(thr) && state.cash >= SAT_SIZE) {
        const id = state.clientId();
        m.satBuyId = id;
        m.satBuySeq = state.seq;
        m.satEntry = close;
        m.satHeld = 0;
        const buy: BuyInput = { side: 'buy', symbol, notional_quote_units: SAT_SIZE, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id };
        orders.push(buy);
      }
    }
    return orders;
  },
});
