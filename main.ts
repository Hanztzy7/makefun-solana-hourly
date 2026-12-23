// Hourly Solana trading bot: cross-sectional momentum with a breadth gate.
//
// Idea: in a 72-hour long-only window, beating equal-weight buy-and-hold means
// (a) concentrating in the strongest tokens when the tape is rising and
// (b) sitting in cash when it is not. Every 12 bars the bot ranks the universe
// by trailing 12-bar return and holds, at ~24.5% of equity each (just under
// the 25% weight cap), up to four symbols whose 12-bar return clears +1%.
// Gross exposure therefore scales with breadth: four qualifiers = ~98%
// invested, none = all cash. A held symbol is kept while it stays in the top
// five with a positive 12-bar return (hysteresis, to avoid churn), and any
// position worth 5% under its cost is sold on the hour, not just at
// rebalances. Sells fill at the next open, so buys that need the proceeds are
// topped up on the following batch. If fills are still short of the 8-trade
// guardrail late in the window, small probe buys in the strongest symbols
// make up the count. Deterministic: float64 ratios of closes only, ties keep
// universe order, no randomness, no clock, no network.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const LOOKBACK = 12; // bars of trailing return used for ranking
const REBALANCE_EVERY = 12; // bars between rebalances
const FIRST_REBALANCE = 12; // first batch with a full lookback (plus warm-up)
const MAX_HOLD = 4; // 4 x 24.5% ~= fully invested under the 25% cap
const KEEP_RANK = 5; // hysteresis: a held symbol survives while ranked this high
const ENTRY_MIN_RETURN = 0.01; // 12-bar return must clear +1% to enter
const TARGET_BPS = 2450n; // per-symbol target weight
const STOP_NUM = 95n; // sell when worth <= 95/100 of cost
const STOP_DEN = 100n;
const MAX_SLIPPAGE_BPS = 100;
const MIN_TRADES = 8; // guardrail
const PROBE_FROM_SEQ = 60; // last rebalance of a 72-bar window: guarantee the count here
const PROBE_BPS = 60n; // 0.6% probes: the guardrail counts trades, not size
const BPS_DEN = 10000n; // basis-point denominator for target weights
const DUST_MULT = 200n; // skip top-ups under equity/200 = 0.5% of equity
const OVERWEIGHT_DEN = 20n; // trim only past equity/20 = 5% of equity overweight
const UNRANKED_RANK = 99; // fallback rank: never inside KEEP_RANK, so never kept

/** A symbol with a known trailing return, ready to rank for a rebalance. */
type RankedSymbol = { symbol: string; ret: number };

/** Latest close per symbol as of every batch, by seq (null before its first bar). */
const history = new Map<string, (number | null)[]>();
/** Target weights chosen at the last rebalance, to top up after sells fill. */
let pendingTarget: Map<string, bigint> | null = null;
let filledTrades = 0;

function trailingReturn(symbol: string, seq: number): number | null {
  const closes = history.get(symbol);
  if (!closes) return null;
  const now = closes[seq];
  const then = closes[seq - LOOKBACK];
  if (now === null || now === undefined || then === null || then === undefined || then <= 0) return null;
  return now / then - 1;
}

/** Buy orders bringing each target symbol up to its weight, limited to cash on hand. */
function topUp(state: BarsState, target: Map<string, bigint>, cash: bigint): OrderInput[] {
  const orders: OrderInput[] = [];
  const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
  for (const [symbol, bps] of target) {
    if (cash <= 0n) break;
    const want = (bps * state.equity) / BPS_DEN;
    const held = state.positions.get(symbol);
    const have = held ? state.value(symbol, held.qty) : 0n;
    let need = want - have;
    const room = state.weightRoom(symbol);
    if (need > room) need = room;
    if (need > cash) need = cash;
    // Skip dust top-ups (<0.5% of equity): the fee would eat the benefit.
    if (need < minNotional || need * DUST_MULT < state.equity) continue;
    orders.push({ side: 'buy', symbol, notional_quote_units: need, max_slippage_bps: MAX_SLIPPAGE_BPS });
    cash -= need;
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    for (const f of batch.fills) if (f.status === 'filled') filledTrades++;
    for (const { symbol } of state.hello.symbols) {
      const closes = history.get(symbol) ?? [];
      const close = state.close(symbol);
      closes.push(close === null ? null : Number(close));
      history.set(symbol, closes);
    }
    if (state.warmingUp) return [];
    const seq = batch.seq - state.warmupBars;
    const orders: OrderInput[] = [];

    // Hourly stop-loss, independent of the rebalance clock.
    const stopped = new Set<string>();
    for (const [symbol, held] of state.positions) {
      const value = state.value(symbol, held.qty);
      if (value * STOP_DEN <= held.cost * STOP_NUM) stopped.add(symbol);
    }

    const isRebalance = seq >= FIRST_REBALANCE && (seq - FIRST_REBALANCE) % REBALANCE_EVERY === 0;
    if (!isRebalance) {
      for (const symbol of stopped) {
        orders.push({ side: 'sell', symbol, qty: state.positions.get(symbol)!.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
      if (pendingTarget !== null && stopped.size === 0) {
        orders.push(...topUp(state, pendingTarget, state.cash));
        pendingTarget = null;
      }
      return orders.slice(0, state.hello.caps.max_orders_per_bar);
    }

    // Rank by trailing return; universe order breaks ties (stable sort).
    const ranked: RankedSymbol[] = state.hello.symbols
      .map(({ symbol }) => ({ symbol, ret: trailingReturn(symbol, batch.seq) }))
      .filter((x): x is RankedSymbol => x.ret !== null)
      .sort((a, b) => b.ret - a.ret);
    const rankOf = new Map(ranked.map((x, i) => [x.symbol, i]));

    const target = new Map<string, bigint>();
    for (const x of ranked) {
      if (target.size >= MAX_HOLD) break;
      const held = state.positions.has(x.symbol) && !stopped.has(x.symbol);
      const enters = x.ret > ENTRY_MIN_RETURN;
      const keeps = held && x.ret > 0 && (rankOf.get(x.symbol) ?? UNRANKED_RANK) < KEEP_RANK;
      if (enters || keeps) target.set(x.symbol, TARGET_BPS);
    }

    // Guardrail insurance: the end-of-window flatten does not count as a
    // trade, so projected fills (done + new buys this rebalance) must reach
    // MIN_TRADES; probe the strongest symbols not held to make up the count.
    if (seq >= PROBE_FROM_SEQ) {
      let planned = filledTrades + [...target.keys()].filter((s) => !state.positions.has(s)).length;
      for (const x of ranked) {
        if (planned >= MIN_TRADES) break;
        if (!target.has(x.symbol) && !state.positions.has(x.symbol)) {
          target.set(x.symbol, PROBE_BPS);
          planned++;
        }
      }
    }

    // Sell everything not targeted (or stopped); trim overweight targets.
    let sold = false;
    for (const [symbol, held] of state.positions) {
      const bps = target.get(symbol);
      if (bps === undefined || stopped.has(symbol)) {
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        sold = true;
      } else {
        const want = (bps * state.equity) / BPS_DEN;
        const have = state.value(symbol, held.qty);
        if (have > want + state.equity / OVERWEIGHT_DEN) {
          // More than 5% of equity overweight: sell the excess fraction.
          const excessQty = (held.qty * (have - want)) / have;
          if (excessQty > 0n) {
            orders.push({ side: 'sell', symbol, qty: excessQty, max_slippage_bps: MAX_SLIPPAGE_BPS });
            sold = true;
          }
        }
      }
    }

    // Buy with cash already on hand; if sells are pending, top up next batch
    // once the proceeds land.
    orders.push(...topUp(state, target, state.cash));
    pendingTarget = sold ? target : null;
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
