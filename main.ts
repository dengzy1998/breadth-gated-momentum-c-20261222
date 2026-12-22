// Breadth-Gated Momentum Rider C (top-2, 6-bar rotation, gentler exposure gate):
// deterministic hourly-bar paper-trading bot for make.fun's solana-bars-1h
// template (7 Solana assets, $10,000 paper USDC, long only, 25% max weight per asset,
// 10bps fee + 5bps slippage, orders decided on bar k fill at bar k+1 open).
//
// Idea: buy-and-hold is the prize gate, so the bot starts near it and then earns its
// margin three ways. (1) Cross-sectional momentum tilt: every 6 bars it scores
// each asset on blended 3/6/12/24-bar returns minus a volatility penalty and rotates
// toward the top 2. (2) Breadth-gated exposure (the hedge): when few assets are
// above their 12-bar-ago close it cuts total exposure to 35%, mid breadth
// 65%, broad strength 100% -- cash is the hedge in a falling tape, which is
// where buy-and-hold bleeds. (3) An activity floor: if fills pace below ~84 over the
// 72-bar final window it makes small $30 probe rotations from the weakest held asset
// toward the strongest, so the entry never dies on inactivity guardrails.
// Sells and buys never share a reply (sell proceeds land next open); the bar after a
// rebalance is a catch-up buy bar. No clock, no randomness, no network: two runs of
// the same window produce byte-identical action logs.
//
// Offline evidence (dev kit bars, cold-start 72h windows + block-bootstrap stress):
// recorded in the entry's submission notes.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const TOP_N = 2;
const REBALANCE_EVERY = 6;
const INIT_EXPOSURE = 0.7;
const EXPO_LOW = 0.35;
const EXPO_MID = 0.65;
const MAX_SLIPPAGE_BPS = 1000;
// Probe size: $30 keeps round-trip cost near $0.09 at 15bps/side while still
// clearing the $1 minimum notional with room to spare.
const PROBE_USD = 30;
const FILL_TARGET = 84;
const FINAL_BARS = 72;

const history = new Map<string, number[]>();
let fillsSeen = 0;
let probeBuyPending: string | null = null;

function score(state: BarsState, symbol: string): number | null {
  const h = history.get(symbol);
  if (!h || h.length < 4) return null;
  const legs: [number, number][] = [[0.2, 3], [0.3, 6], [0.3, 12], [0.2, 24]];
  let acc = 0;
  let wsum = 0;
  for (const [w, lb] of legs) {
    if (h.length > lb) {
      acc += w * (h[h.length - 1] / h[h.length - 1 - lb] - 1);
      wsum += w;
    }
  }
  if (wsum === 0) return null;
  const rets: number[] = [];
  for (let i = Math.max(1, h.length - 12); i < h.length; i++) rets.push(Math.log(h[i] / h[i - 1]));
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const vol = Math.sqrt(rets.reduce((a, b) => a + (b - mean) * (b - mean), 0) / rets.length);
  return acc / wsum - 0.5 * vol * Math.sqrt(12) * 0.1;
}

function targetWeights(state: BarsState, rel: number): Map<string, number> {
  const symbols = state.hello.symbols.map((s) => s.symbol);
  const scores = new Map<string, number>();
  for (const s of symbols) {
    const sc = score(state, s);
    if (sc !== null) scores.set(s, sc);
  }
  const lb = Math.min(12, rel);
  let breadth = 0.5;
  if (lb > 0) {
    let up = 0;
    for (const s of symbols) {
      const h = history.get(s)!;
      if (h.length > lb && h[h.length - 1] > h[h.length - 1 - lb]) up++;
    }
    breadth = up / symbols.length;
  }
  let exposure = breadth >= 0.57 ? 1.0 : breadth >= 0.29 ? EXPO_MID : EXPO_LOW;
  const ranked = [...scores.keys()].sort((a, b) => scores.get(b)! - scores.get(a)!);
  let chosen = ranked.slice(0, TOP_N).filter((s) => scores.get(s)! > -0.002);
  if (chosen.length === 0) {
    chosen = ranked.slice(0, 2);
    exposure = Math.min(exposure, 0.3);
  }
  const raw = new Map(chosen.map((s, i) => [s, Math.max(0.05, 0.3 - 0.05 * i)]));
  const tot = [...raw.values()].reduce((a, b) => a + b, 0);
  return new Map(chosen.map((s) => [s, Math.min(0.25, (exposure * raw.get(s)!) / tot)]));
}

await runBars({
  onBatch(state, batch) {
    for (const f of batch.fills) if (f.status === 'filled') fillsSeen++;
    for (const { symbol } of state.hello.symbols) {
      const h = history.get(symbol) ?? [];
      const c = state.close(symbol);
      const scale = state.symbols.get(symbol)!.price_scale;
      h.push(c === null ? (h[h.length - 1] ?? 0) : Number(c) / 10 ** scale);
      history.set(symbol, h);
    }
    if (state.warmingUp) return [];
    const rel = batch.seq - state.warmupBars;
    const equityUsd = Number(state.equity) / 1e6;
    const cashUsd = Number(state.cash) / 1e6;
    const minNotional = Number(state.hello.fees.min_notional_quote_units);
    const orders: OrderInput[] = [];

    if (rel === 0) {
      const symbols = state.hello.symbols.map((s) => s.symbol).filter((s) => state.close(s) !== null);
      const slice = Math.floor(((INIT_EXPOSURE * equityUsd) / symbols.length) * 1e6);
      for (const s of symbols) {
        const room = state.weightRoom(s);
        const spend = BigInt(slice) < room ? BigInt(slice) : room;
        if (spend >= BigInt(minNotional)) {
          orders.push({ side: 'buy', symbol: s, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      }
      return orders;
    }

    const isRebalance = rel >= 6 && (rel % REBALANCE_EVERY === 0 || (rel - 1) % REBALANCE_EVERY === 0);
    if (isRebalance) {
      const target = targetWeights(state, rel);
      const deadband = Math.max(20, 0.015 * equityUsd);
      let sold = false;
      for (const [symbol, p] of state.positions) {
        const have = Number(state.value(symbol, p.qty)) / 1e6;
        const want = (target.get(symbol) ?? 0) * equityUsd;
        if (have - want > deadband && have > 0) {
          const frac = Math.min(1, (have - want) / have);
          const qty = (p.qty * BigInt(Math.floor(frac * 1e6))) / 1000000n;
          if (qty > 0n) {
            orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
            sold = true;
          }
        }
      }
      if (!sold) {
        let budget = cashUsd * 0.995;
        for (const [symbol, w] of target) {
          const have = Number(state.value(symbol, state.positions.get(symbol)?.qty ?? 0n)) / 1e6;
          const need = w * equityUsd - have;
          if (need > deadband && budget > 20) {
            const roomUsd = Number(state.weightRoom(symbol)) / 1e6;
            const spendUsd = Math.min(need, budget, roomUsd);
            if (spendUsd > 20) {
              orders.push({ side: 'buy', symbol, notional_quote_units: BigInt(Math.floor(spendUsd * 1e6)), max_slippage_bps: MAX_SLIPPAGE_BPS });
              budget -= spendUsd;
            }
          }
        }
      }
      if (orders.length > 0) return orders.slice(0, state.hello.caps.max_orders_per_bar);
    }

    // Activity floor: small probe rotations when fill pace lags the target.
    const expected = (FILL_TARGET * Math.min(rel, FINAL_BARS)) / FINAL_BARS;
    if (rel >= 8 && rel < FINAL_BARS - 4 && fillsSeen < expected - 6) {
      if (probeBuyPending !== null && cashUsd > PROBE_USD + 5) {
        const roomUsd = Number(state.weightRoom(probeBuyPending)) / 1e6;
        if (roomUsd > PROBE_USD) {
          orders.push({ side: 'buy', symbol: probeBuyPending, notional_quote_units: BigInt(PROBE_USD * 1000000), max_slippage_bps: MAX_SLIPPAGE_BPS });
          probeBuyPending = null;
          return orders;
        }
        probeBuyPending = null;
      }
      if (rel % 2 === 0 && state.positions.size > 0) {
        let weakest: string | null = null;
        let weakestScore = Infinity;
        let strongest: string | null = null;
        let strongestScore = -Infinity;
        for (const s of state.hello.symbols.map((x) => x.symbol)) {
          const sc = score(state, s);
          if (sc === null) continue;
          if (sc > strongestScore) { strongestScore = sc; strongest = s; }
          if (state.positions.has(s) && sc < weakestScore) { weakestScore = sc; weakest = s; }
        }
        if (weakest !== null && strongest !== null && weakest !== strongest) {
          const p = state.positions.get(weakest)!;
          const have = Number(state.value(weakest, p.qty)) / 1e6;
          if (have > PROBE_USD * 2) {
            const qty = (p.qty * BigInt(Math.floor((PROBE_USD / have) * 1e6))) / 1000000n;
            if (qty > 0n) {
              orders.push({ side: 'sell', symbol: weakest, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
              probeBuyPending = strongest;
              return orders;
            }
          }
        }
      }
    }
    return orders;
  },
});
