// TokenScope's model (radar-2): one snapshot of the protocol universe in, one ranked board out.
//
// The board ranks every protocol the snapshot can rank as pre-token: the whole 40-protocol
// watchlist plus every rankable protocol below the $50M floor, 226 rows in all. A protocol is
// pre-token when the snapshot records no token for it at all (no market cap, no CoinGecko id,
// no symbol). Live-token protocols are kept apart in their own view, shown at the market's own
// values, never mixed into the ranked board.
//
// Implied value follows only from the snapshot's own figures, through four factors:
//
//   comparable multiple M: the median market-cap-to-TVL ratio of the live-token protocols in
//     the same category (three or more of them), else the median across all live-token
//     protocols; clamped to [0.05, 1.50] so a thin category cannot dominate. The multiple is
//     computed from this snapshot, never written in by hand.
//   growth G: 1 + 0.5 x clamp(change_7d, -50, +100) / 100. No 7-day figure counts as 0.
//   runway R: 0.70 + 0.30 x min(age_days, 730) / 730. A protocol that has run longer with no
//     token has had longer to build the usage a launch would price; unknown age counts as
//     180 days.
//   breadth B: 1 + 0.02 x min(chains - 1, 5). A protocol live on more chains reaches more users.
//
//   implied_value_usd = max(1, round(tvl_usd x M x G x R x B))
//
// No protocol name is ever special-cased: the same function scores every row, and the board
// is sorted by implied value with ties broken by slug, so two runs write identical bytes.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, as the dashboard states them. */
export interface ModelConstants {
  multiple_floor: number;
  multiple_cap: number;
  multiple_min_live: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  runway_floor: number;
  runway_range: number;
  runway_days: number;
  unknown_age_days: number;
  breadth_step: number;
  breadth_max: number;
}

export const MODEL: ModelConstants = {
  multiple_floor: 0.05,
  multiple_cap: 1.5,
  multiple_min_live: 3,
  growth_weight: 0.5,
  growth_floor: -50,
  growth_cap: 100,
  runway_floor: 0.7,
  runway_range: 0.3,
  runway_days: 730,
  unknown_age_days: 180,
  breadth_step: 0.02,
  breadth_max: 5,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-2';

/** How many live-token protocols the dashboard's Already trading view carries, by market cap. */
export const LIVE_ROWS = 12;

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  model: {
    multiple: number;
    multiple_basis: 'category' | 'global';
    growth_pct: number;
    growth_multiplier: number;
    runway_multiplier: number;
    breadth_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** A live-token protocol: it already trades, so the board shows the market's own value. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard renders, from the snapshot. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  global_multiple: number;
  category_multiples: Record<string, { multiple: number; live_count: number; basis: 'category' | 'global' }>;
  rows: BoardRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** The median of a sorted list of numbers. */
function median(sorted: number[]): number {
  const n = sorted.length;
  if (n === 0) throw new Error('median of no values');
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is one the board may rank: pre-token, not an exchange, not a versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

/**
 * Whether a protocol already trades and belongs in the dashboard's Already trading view:
 * it has a token with a market cap and a positive TVL, and it is not an exchange — an
 * exchange's token is valued against a trading business, not against locked value, so the
 * view keeps exchanges out. (The model's comparables are a wider set: every protocol with
 * a market cap and a positive TVL, exchanges included — see categoryMultiples.)
 */
export function isLiveToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null && p.tvl_usd > 0 && p.category !== 'CEX';
}

/** The comparable multiple for one category, from the snapshot's own live-token protocols. */
export function categoryMultiples(snapshot: Snapshot, model: ModelConstants): {
  global: number;
  byCategory: Map<string, { multiple: number; live_count: number; basis: 'category' | 'global' }>;
} {
  const byCat = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of snapshot.protocols) {
    // A comparable is any protocol the snapshot gives a market cap and a positive TVL:
    // exchanges included, and a zero market cap counts as a zero ratio. The prototype
    // validated this set, and its global median is 0.1689.
    if (p.mcap_usd === null || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio)) continue;
    all.push(ratio);
    const key = p.category ?? 'Uncategorized';
    const list = byCat.get(key) ?? [];
    list.push(ratio);
    byCat.set(key, list);
  }
  all.sort((a, b) => a - b);
  const globalRaw = median(all);
  const clamp = (v: number): number => Math.min(model.multiple_cap, Math.max(model.multiple_floor, v));
  const global = clamp(globalRaw);
  const byCategory = new Map<string, { multiple: number; live_count: number; basis: 'category' | 'global' }>();
  for (const [cat, ratios] of byCat) {
    ratios.sort((a, b) => a - b);
    if (ratios.length >= model.multiple_min_live) {
      byCategory.set(cat, { multiple: clamp(median(ratios)), live_count: ratios.length, basis: 'category' });
    } else {
      byCategory.set(cat, { multiple: global, live_count: ratios.length, basis: 'global' });
    }
  }
  return { global, byCategory };
}

export interface ScoredProtocol {
  implied: number;
  multiple: number;
  multipleBasis: 'category' | 'global';
  growthPct: number;
  growthMult: number;
  runwayMult: number;
  breadthMult: number;
  age: number | null;
}

/** The four factors and the implied value one protocol gets under `model`. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  model: ModelConstants,
  multiples: { global: number; byCategory: Map<string, { multiple: number; live_count: number; basis: 'category' | 'global' }> },
): ScoredProtocol {
  const age = ageDays(asOf, protocol.listed_at);
  const entry = multiples.byCategory.get(protocol.category ?? 'Uncategorized');
  const multiple = entry === undefined ? multiples.global : entry.multiple;
  const multipleBasis: 'category' | 'global' = entry === undefined ? 'global' : entry.basis;
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const runwayMult =
    model.runway_floor + (Math.min(Math.max(ageForModel, 0), model.runway_days) / model.runway_days) * model.runway_range;
  const breadthMult = 1 + model.breadth_step * Math.min(Math.max(protocol.chains.length - 1, 0), model.breadth_max);
  const implied = Math.max(1, Math.round(protocol.tvl_usd * multiple * growthMult * runwayMult * breadthMult));
  return { implied, multiple, multipleBasis, growthPct, growthMult, runwayMult, breadthMult, age };
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const multiples = categoryMultiples(snapshot, model);
  const index = bySlug(snapshot.protocols);
  const watchlist = new Set(snapshot.watchlist);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug on it, whatever its size.
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: every rankable pre-token protocol below the floor, not just the top few.
  // A chosen protocol stays chosen; the floor is a starting line, not a ceiling.
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd) chosen.set(p.slug, p);
  }

  const scored = [...chosen.values()].map((p) => {
    const s = impliedValue(p, snapshot.as_of, model, multiples);
    return { p, ...s };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    watchlist: watchlist.has(s.p.slug),
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      multiple: Math.round(s.multiple * 1e4) / 1e4,
      multiple_basis: s.multipleBasis,
      growth_pct: Math.round(s.growthPct * 1e4) / 1e4,
      growth_multiplier: Math.round(s.growthMult * 1e4) / 1e4,
      runway_multiplier: Math.round(s.runwayMult * 1e4) / 1e4,
      breadth_multiplier: Math.round(s.breadthMult * 1e4) / 1e4,
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age),
  }));
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 500_000_000) return 200;
  if (p.tvl_usd >= 50_000_000) return 120;
  return 60;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 60;
  if (age < 90) return 90;
  if (age < 365) return 60;
  return 45;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** The category's core farming action, in the words a farmer can follow. */
function coreAction(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return `Lend $${capital} of USDC on ${name} (${chain}) and leave the loan open so the position stays active.`;
  }
  if (c.includes('dex') || c.includes('swap') || c.includes('liquidity manager')) {
    return `Add $${capital} of liquidity to ${name}'s deepest pool on ${chain} and keep the LP tokens in your wallet.`;
  }
  if (c.includes('bridge')) {
    return `Bridge $${capital} of USDC into ${chain} through ${name}, then put the bridged funds to work in its app.`;
  }
  if (c.includes('stak') || c.includes('restak')) {
    return `Stake $${capital} through ${name} on ${chain} and keep the receipt token as proof of the stake.`;
  }
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('option')) {
    return `Post $${capital} of USDC as margin on ${name} (${chain}) and open one small hedged position.`;
  }
  if (c.includes('rwa') || c.includes('stable')) {
    return `Mint or hold $${capital} of ${name}'s yield-bearing asset on ${chain} and keep it in your wallet.`;
  }
  if (c.includes('curator') || c.includes('allocator') || c.includes('vault')) {
    return `Deposit $${capital} into a ${name} vault on ${chain} and hold the vault shares.`;
  }
  if (c.includes('prediction')) {
    return `Fund ${name} with $${capital} and place one prediction-market position on ${chain}.`;
  }
  if (c.includes('yield') || c.includes('farm') || c.includes('leveraged')) {
    return `Deposit $${capital} into ${name}'s highest-yield strategy on ${chain} and leave it compounding.`;
  }
  return `Open a $${capital} position in ${name} on ${chain} and keep it active in the app.`;
}

/** One step as a single string: its action, then its cost and time, within the gate's 20..600 characters. */
function stepText(s: string): string {
  let out = s;
  if (out.length > 600) out = `${out.slice(0, 596)}...`;
  if (out.length < 20) out = `${out} Keep the position open and check the protocol's own page.`;
  return out;
}

/**
 * A protocol's farm plan: five steps, each an action with a cost and a time. Every step names
 * the protocol, its chain or its category, so no two protocols share a plan unless their own
 * records are the same; nothing here is a hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = capital >= 200 ? 8 : capital >= 120 ? 5 : 3;
  const second = p.chains.length > 1 ? p.chains[1]! : null;
  const steps: string[] = [
    stepText(
      `Open a fresh wallet that holds only the funds you plan to farm with, fund it with $${capital + 20} on ${chain} for ${p.name}, and keep its seed phrase offline. Cost: about $${gas} of gas for the first transactions. Time: 10 minutes.`,
    ),
    stepText(
      `${coreAction(p, capital, chain)} Cost: $${capital} of capital and about $${gas} of gas. Time: 15 minutes to set up.`,
    ),
    stepText(
      second === null
        ? `Seven days later, repeat the same position on ${p.name} once more so the activity shows as sustained use rather than a single deposit. Cost: about $${gas} of gas. Time: 10 minutes.`
        : `Repeat the same position for ${p.name} on ${second} as well, so your activity is counted on two of its chains. Cost: about $${gas} of gas. Time: 15 minutes.`,
    ),
    stepText(
      `Do one qualifying action each week on ${p.name}, such as a deposit, a swap or a vote, and hold the position for at least ${hold} days so the activity is counted in more than one snapshot. Cost: about $2 of gas a week, the $${capital} stays in the position. Time: 10 minutes a week, ${hold} days in all.`,
    ),
    stepText(
      `Before you withdraw from ${p.name}, open its own points or rewards page from the link it publishes and claim only there, never through a link someone sends you. Cost: no fee to check, and never pay to claim. Time: 10 minutes. Write the wallet, the dates and every transaction in a farm log.`,
    ),
  ];
  return steps;
}

/** The live-token protocols, by market cap, for the dashboard's Already trading view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const multiples = categoryMultiples(snapshot, model);
  const early = board.filter((r) => !r.watchlist).length;
  const categoryTable: RadarData['category_multiples'] = {};
  for (const [cat, entry] of multiples.byCategory) {
    categoryTable[cat] = { multiple: entry.multiple, live_count: entry.live_count, basis: entry.basis };
  }
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    global_multiple: multiples.global,
    category_multiples: categoryTable,
    rows: board,
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 100_000_000_000_000) {
      return `${r.slug} has implied value ${r.implied_value_usd}`;
    }
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.TOKENSCOPE=${JSON.stringify(radar)};\n`;
}
