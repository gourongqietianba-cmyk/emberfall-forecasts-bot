// Emberfall Forecasts — live prediction-market bot for predicted-predictions-week-01.
// Node 22+, standard library only. Runs on the entrant's own machine against
// https://api.predicted.gg; prices come from Polymarket's public APIs because
// predicted.gg serves no quotes.
//
// Strategy (built for MPPM gamma=10, which punishes variance hard):
//   * Hold a diversified basket of liquid YES favourites: contracts priced
//     0.50-0.92 with tight books, ranked by Polymarket 24h volume. Prediction
//     markets tend to underprice favourites slightly, and favourites drift
//     rather than jump, which suits the variance-averse scoring.
//   * Each contract's target is up to 3% of equity, scaled by favourite
//     strength: a 0.85 contract earns the full allocation, a 0.55 contract
//     earns much less. Total exposure is capped at 30% of equity; most cash
//     stays idle by design.
//   * The basket is refreshed every 6 hours (new liquid favourites rotate in,
//     stale ones rotate out at half size while held) and positions are
//     rebalanced every 10 minutes whenever they drift at least 0.12% of
//     equity from target. Because target size follows the price, a contract
//     that strengthens gets topped up and one that weakens gets trimmed —
//     steady, meaningful turnover without churn for its own sake.
//   * Exits: a contract that falls below 0.45 (no longer a favourite) or
//     rises above 0.96 (nearly settled, little left to earn) is sold.
//
// Required environment (never commit keys):
//   CT_API_KEY     API key for the bound predicted.gg agent
//   RACE_COMMIT8   First 8 hex chars of the submitted commit SHA (order tags)
// Optional: PREDICTED_API_URL / CT_API_URL, POLL_INTERVAL_SEC (default 60),
//           MAX_POSITION_FRAC (default 0.03, hard-capped at 0.03), ONCE=1.

import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const COMMIT8_RE = /^[0-9a-f]{8}$/i;
const YES_SUFFIX = '_YES.POLYMARKET';
const BASKET_SIZE = 10;
const GROSS_CAP_FRAC = 0.3;
const REBALANCE_BAND_FRAC = 0.0012; // trade if |delta| exceeds 0.12% of equity
const EVAL_INTERVAL_MS = 600_000; // rebalance check every 10 minutes
const PICK_REFRESH_MS = 6 * 3_600_000; // basket refresh every 6 hours
const PICK_MIN_PRICE = 0.5;
const PICK_MAX_PRICE = 0.92;
const PICK_MAX_SPREAD = 0.04;
const EXIT_BELOW = 0.45;
const EXIT_ABOVE = 0.96;
const DAY_MS = 86_400_000;
const MIN_ORDER_USD = 25; // skip dust-sized rebalances: they cost a tagged order slot for no exposure change

function requiredEnv(name) {
  const val = process.env[name]?.trim();
  if (!val) throw new Error(`Missing required environment variable: ${name}`);
  return val;
}

async function apiJson(state, path, init = {}) {
  const res = await fetch(`${state.baseUrl}${path}`, {
    ...init,
    signal: AbortSignal.timeout(30_000),
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${state.apiKey}`,
      ...(init.headers ?? {}),
    },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${body.slice(0, 300)}`);
  return JSON.parse(body);
}

async function fetchJson(url, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: { accept: 'application/json', 'content-type': 'application/json' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res.json();
}

/** predicted.gg's symbol for one side of a Polymarket market, from its slug. */
function contractSymbol(slug, side, token) {
  const suffix = `_${side}.POLYMARKET`;
  let name = slug.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');
  const room = 64 - suffix.length;
  if (name.length > room) {
    const hash = createHash('sha256').update(`${name}:${token}`).digest('hex').slice(0, 8).toUpperCase();
    name = `${name.slice(0, room - 9).replace(/_$/, '')}_${hash}`;
  }
  return name + suffix;
}

/** Match predicted.gg symbols to Polymarket tokens via the most-traded markets. */
async function findContracts(symbols) {
  const wanted = new Set(symbols);
  const found = new Map();
  const list = (v) => (Array.isArray(v) ? v : JSON.parse(v || '[]'));
  for (let offset = 0; offset < 500 && found.size < wanted.size; offset += 100) {
    const markets = await fetchJson(
      `https://gamma-api.polymarket.com/markets?active=true&closed=false&order=volume24hr&ascending=false&limit=100&offset=${offset}`,
    );
    for (const m of markets) {
      const tokens = list(m.version === 'v2' ? m.positionIds : m.clobTokenIds);
      if (!m.slug || tokens.length !== 2) continue;
      for (const [i, side] of ['YES', 'NO'].entries()) {
        const symbol = contractSymbol(m.slug, side, tokens[i]);
        if (wanted.has(symbol)) {
          found.set(symbol, { symbol, token: tokens[i], volume: Number(m.volume24hr) || 0, endsAt: Date.parse(m.endDate) });
        }
      }
    }
    if (markets.length < 100) break;
  }
  return found;
}

/** Best bid/ask/mid per Polymarket token, in one call. */
async function fetchBooks(tokens) {
  const books = new Map();
  if (tokens.length === 0) return books;
  const docs = await fetchJson('https://clob.polymarket.com/books', {
    method: 'POST',
    body: JSON.stringify(tokens.map((t) => ({ token_id: t }))),
  });
  for (const doc of docs) {
    const bid = Math.max(...(doc.bids ?? []).map((l) => Number(l.price)));
    const ask = Math.min(...(doc.asks ?? []).map((l) => Number(l.price)));
    if (Number.isFinite(bid) && Number.isFinite(ask) && ask > 0) {
      books.set(doc.asset_id, { bid, ask, mid: (bid + ask) / 2 });
    }
  }
  return books;
}

/** Pick the basket: liquid YES favourites, most traded first. */
async function pickBasket(state) {
  const listed = [];
  let cursor = '';
  do {
    const page = await apiJson(
      state,
      `/v1/instruments?asset_class=prediction&resolution_status=open&limit=500${cursor && `&cursor=${encodeURIComponent(cursor)}`}`,
    );
    for (const i of page.items) {
      if (i.tradable && !i.close_only && i.symbol.endsWith(YES_SUFFIX)) listed.push(i.symbol);
    }
    cursor = page.has_more ? page.next_cursor : '';
  } while (cursor);
  if (listed.length === 0) return [];

  const contracts = [...(await findContracts(listed)).values()]
    // Avoid contracts settling within two days: settlement jumps are exactly
    // the variance MPPM gamma=10 punishes most.
    .filter((c) => c.endsAt > Date.now() + 2 * DAY_MS)
    .sort((a, b) => b.volume - a.volume);
  const books = await fetchBooks(contracts.map((c) => c.token));
  const picks = contracts
    .filter(({ token }) => {
      const book = books.get(token);
      return book && book.mid >= PICK_MIN_PRICE && book.mid <= PICK_MAX_PRICE && book.ask - book.bid <= PICK_MAX_SPREAD;
    })
    .slice(0, BASKET_SIZE);
  for (const c of picks) state.tokens.set(c.symbol, c.token);
  return picks.map((c) => c.symbol);
}

/** Target fraction of equity for a contract at `price` (0 = exit). */
function targetFrac(state, price, inBasket) {
  if (price < EXIT_BELOW || price > EXIT_ABOVE) return 0;
  const strength = Math.max(0.25, Math.min(1, (price - 0.5) / 0.35));
  // Held contracts that rotated out of the basket are kept at half size
  // rather than dumped, unless the exit rules above fire.
  return state.maxPosFrac * strength * (inBasket ? 1 : 0.5);
}

function floorQty(qty) {
  return (Math.floor(qty * 100 + 1e-9) / 100).toFixed(2);
}

async function placeOrder(state, symbol, side, fields) {
  state.seq += 1;
  const clientOrderId = `mf1.${state.commit8}.${state.seq}`;
  const accepted = await apiJson(state, '/v1/orders', {
    method: 'POST',
    body: JSON.stringify({
      client_order_id: clientOrderId,
      symbol,
      asset_class: 'prediction',
      side,
      type: 'market',
      time_in_force: 'gtc',
      ...fields,
    }),
  });
  const size = fields.notional ? `$${fields.notional}` : fields.qty;
  console.log(
    `[${new Date().toISOString()}] ${side} ${size} ${symbol} id=${clientOrderId} ` +
      `order=${accepted.receipt?.order_id ?? accepted.order?.id ?? ''} status=${accepted.order?.status ?? 'accepted'}`,
  );
}

async function step(state) {
  const [account, posList] = await Promise.all([
    apiJson(state, '/v1/account'),
    apiJson(state, '/v1/positions'),
  ]);
  const equity = Number(account.equity ?? 0);
  if (!Number.isFinite(equity) || equity <= 0) throw new Error('Equity unavailable');
  const positions = new Map(
    (posList.items ?? [])
      .filter((p) => String(p.symbol).endsWith(YES_SUFFIX))
      .map((p) => [String(p.symbol), { qty: Number(p.qty ?? 0), qtyText: String(p.qty ?? '0') }]),
  );

  if (Date.now() >= state.nextPick) {
    try {
      const picks = await pickBasket(state);
      if (picks.length > 0) {
        state.basket = picks;
        state.nextPick = Date.now() + PICK_REFRESH_MS;
        console.log(`[${new Date().toISOString()}] basket (${picks.length}): ${picks.join(', ')}`);
      } else {
        console.warn(`[${new Date().toISOString()}] no contracts to pick yet; retrying next cycle`);
      }
    } catch (err) {
      console.error(`[${new Date().toISOString()}] basket pick failed, retrying next cycle: ${err.message}`);
    }
  }
  if (state.basket.length === 0) return;
  if (Date.now() < state.nextEval) return;
  state.nextEval = Date.now() + EVAL_INTERVAL_MS;

  const symbols = [...new Set([...state.basket, ...positions.keys()])];
  const unknown = symbols.filter((s) => !state.tokens.has(s));
  if (unknown.length > 0) {
    for (const [symbol, c] of await findContracts(unknown)) state.tokens.set(symbol, c.token);
  }
  const known = symbols.filter((s) => state.tokens.has(s));
  const books = await fetchBooks(known.map((s) => state.tokens.get(s)));

  const plans = [];
  for (const symbol of known) {
    const book = books.get(state.tokens.get(symbol));
    if (!book) continue;
    const frac = targetFrac(state, book.mid, state.basket.includes(symbol));
    plans.push({ symbol, price: book.mid, target: frac * equity });
  }
  const gross = plans.reduce((a, p) => a + p.target, 0);
  if (gross > equity * GROSS_CAP_FRAC) {
    const scale = (equity * GROSS_CAP_FRAC) / gross;
    for (const p of plans) p.target *= scale;
  }

  let traded = 0;
  for (const plan of plans) {
    const pos = positions.get(plan.symbol) ?? { qty: 0, qtyText: '0' };
    const current = pos.qty * plan.price;
    const delta = plan.target - current;
    if (Math.abs(delta) < equity * REBALANCE_BAND_FRAC) continue;
    // Dust guard: a non-exiting rebalance under MIN_ORDER_USD changes nothing
    // material, so leave the position alone until the gap is worth trading.
    if (plan.target !== 0 && Math.abs(delta) < MIN_ORDER_USD) continue;
    try {
      if (delta > 0) {
        await placeOrder(state, plan.symbol, 'buy', { notional: delta.toFixed(2) });
        traded += 1;
      } else if (plan.target === 0 && pos.qty > 0) {
        await placeOrder(state, plan.symbol, 'sell', { qty: pos.qtyText });
        traded += 1;
      } else {
        const qty = floorQty(Math.min(pos.qty, Math.abs(delta) / plan.price));
        if (Number(qty) > 0) {
          await placeOrder(state, plan.symbol, 'sell', { qty });
          traded += 1;
        }
      }
    } catch (err) {
      console.error(`[${new Date().toISOString()}] ${plan.symbol} order refused: ${err.message}`);
    }
  }
  console.log(
    `[${new Date().toISOString()}] eval equity=$${equity.toFixed(2)} basket=${state.basket.length} held=${positions.size} orders=${traded}`,
  );
}

async function main() {
  const commit8 = requiredEnv('RACE_COMMIT8').toLowerCase();
  if (!COMMIT8_RE.test(commit8)) throw new Error('RACE_COMMIT8 must be 8 hex characters');
  const state = {
    baseUrl: (process.env.PREDICTED_API_URL?.trim() || process.env.CT_API_URL?.trim() || 'https://api.predicted.gg').replace(/\/+$/, ''),
    apiKey: requiredEnv('CT_API_KEY'),
    commit8,
    // Hard cap 3% per contract whatever the environment asks for.
    maxPosFrac: Math.min(0.03, Math.max(0.005, Number(process.env.MAX_POSITION_FRAC ?? '0.03'))),
    pollSec: Math.max(30, Number(process.env.POLL_INTERVAL_SEC) || 60),
    seq: Math.floor(Date.now() / 1000),
    basket: [],
    tokens: new Map(),
    nextPick: 0,
    nextEval: 0,
  };
  console.log(
    `Starting Emberfall Forecasts (commit8=${commit8}, maxPosFrac=${state.maxPosFrac}, basket=${BASKET_SIZE}, evalEvery=${EVAL_INTERVAL_MS / 60000}min)`,
  );
  while (true) {
    try {
      await step(state);
    } catch (err) {
      console.error(`[${new Date().toISOString()}] cycle error: ${err.message}`);
    }
    if (process.env.ONCE === '1') break;
    await new Promise((r) => setTimeout(r, state.pollSec * 1000));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
