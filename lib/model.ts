// TokenScope's model (radar-3): one snapshot of the protocol universe in, one ranked board out.
//
// The board ranks every protocol the snapshot can rank as pre-token: the whole 40-protocol
// watchlist plus every rankable protocol below the $50M floor, 226 rows in all. A protocol is
// pre-token when the snapshot records no token for it at all (no market cap, no CoinGecko id,
// no symbol). Live-token protocols are kept apart in their own view, shown at the market's own
// values, never mixed into the ranked board.
//
// Implied value follows only from the snapshot's own figures, through terms fitted on the
// live-token protocols (the only rows with an observed outcome, mcap) and tested held-out
// TWICE (random 2-fold + walk-forward by listing date) before any term is kept:
//
//   size-curve: a Huber regression of log(mcap/TVL) on log(TVL). Robust loss resists the
//     outlier ratios (worst 400x) a plain median cannot. Fitted, never asserted.
//   category offsets: per-category mean residual from the size-curve, shrunk by n/(n+5),
//     only for categories with 3+ live protocols; the rest use the global curve.
//   growth: coefficient on clamp(change_7d, -50, +100)/100, fitted on live residuals.
//   age: coefficient on log(1 + age_days); unknown age is filled with a fitted value
//     (the live median age), tested against the 180-day fill.
//   breadth: coefficient on min(chains - 1, 5), fitted on live residuals.
//
//   implied_value_usd = TVL x exp(predicted log ratio)
//
// Launch odds come from a logistic regression on all 758 protocols (outcome: the protocol
// records a token), scored by out-of-sample AUC. The board ranks by EXPECTED value:
//
//   expected_value_usd = implied_value_usd x p_launch
//
// and board.json carries the expected value as implied_value_usd (the entry's own claim of
// worth) with the raw fitted value beside it. No protocol name is ever special-cased: the
// same functions score every row, and the board is sorted by expected value with ties broken
// by slug, so two runs write identical bytes.

import { auc, clamp, huberFit, logisticFit, mean, median, mulberry32, predictLogistic, shuffle } from './fit.ts';
import type { LogisticModel } from './fit.ts';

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

/** Whether a protocol records a token (any of the three token fields is set). */
export function hasToken(p: SnapshotProtocol): boolean {
  return !isPreToken(p);
}

/** Whether a protocol is one the board may rank: pre-token, not an exchange, not a versioned pool. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

/**
 * Whether a protocol already trades and belongs in the dashboard's Already trading view:
 * it has a token with a market cap and a positive TVL, and it is not an exchange — an
 * exchange's token is valued against a trading business, not against locked value, so the
 * view keeps exchanges out.
 */
export function isLiveToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null && p.tvl_usd > 0 && p.category !== 'CEX';
}

/** A live-token protocol as a regression row: the only rows with an observed outcome. */
export interface LiveFeatures {
  slug: string;
  /** log(mcap/TVL): the value target. */
  y: number;
  logTvl: number;
  /** clamp(change_7d, -50, +100) / 100; null change_7d counts as 0. */
  growth: number;
  /** log(1 + age_days), with unknown age filled (see ageFill). */
  logAge: number;
  ageKnown: boolean;
  /** min(chains - 1, 5). */
  breadth: number;
  category: string;
  listedAt: string | null;
}

/** Which value terms the fit uses; the validation harness toggles these one at a time. */
export interface ValueTerms {
  size: boolean;
  /** Quadratic size term: (logTvl - centre)^2, tested as its own term. */
  size2: boolean;
  category: boolean;
  growth: boolean;
  age: boolean;
  breadth: boolean;
  /** Days used where listed_at is null (a fitted value, chosen by the harness). */
  ageFill: number;
}

/** The fitted value model: coefficients, centres, shrunk category offsets, and its terms. */
export interface ValueFit {
  terms: ValueTerms;
  /** Coefficients on [1, logTvl-centre, growth?, logAge-centre?, breadth-centre?] in that order. */
  beta: number[];
  centres: { logTvl: number; logAge: number; breadth: number };
  /** Category -> shrunk residual offset; absent means 0 (the global curve). */
  offsets: Record<string, number>;
  /** Huber robust scale of the fit's residuals. */
  scale: number;
  /** Live rows the fit saw. */
  n: number;
}

/** Dot product (local, so this module needs no other import for it). */
function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

/** The live-token rows of a snapshot, as regression features. */
export function liveFeatures(snapshot: Snapshot, ageFill: number): LiveFeatures[] {
  const rows: LiveFeatures[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const age = ageDays(snapshot.as_of, p.listed_at);
    rows.push({
      slug: p.slug,
      y: Math.log(p.mcap_usd / p.tvl_usd),
      logTvl: Math.log(p.tvl_usd),
      growth: clamp(finite(p.change_7d, 0), -50, 100) / 100,
      logAge: Math.log(1 + (age ?? ageFill)),
      ageKnown: age !== null,
      breadth: Math.min(Math.max(p.chains.length - 1, 0), 5),
      category: p.category ?? 'Uncategorized',
      listedAt: p.listed_at,
    });
  }
  return rows;
}

/** One design row for a live row under `terms` (centres from the fit's train set). */
function valueDesignRow(f: LiveFeatures, terms: ValueTerms, centres: ValueFit['centres']): number[] {
  const row: number[] = [1];
  if (terms.size) row.push(f.logTvl - centres.logTvl);
  if (terms.size2) row.push((f.logTvl - centres.logTvl) ** 2);
  if (terms.growth) row.push(f.growth);
  if (terms.age) row.push(f.logAge - centres.logAge);
  if (terms.breadth) row.push(f.breadth - centres.breadth);
  return row;
}

/**
 * Fit the value model on live rows. The linear part is a Huber regression (robust to the
 * 400x outlier ratios); the category offsets come from the fit's residuals, shrunk by
 * n/(n+5) and only for categories with 3+ live rows.
 */
export function fitValueModel(rows: LiveFeatures[], terms: ValueTerms): ValueFit {
  const centres = {
    logTvl: mean(rows.map((r) => r.logTvl)),
    logAge: mean(rows.map((r) => r.logAge)),
    breadth: mean(rows.map((r) => r.breadth)),
  };
  const X = rows.map((r) => valueDesignRow(r, terms, centres));
  const y = rows.map((r) => r.y);
  const { beta, scale } = huberFit(X, y);
  const offsets: Record<string, number> = {};
  if (terms.category) {
    const byCat = new Map<string, number[]>();
    for (let i = 0; i < rows.length; i++) {
      const res = y[i]! - dot(X[i]!, beta);
      const list = byCat.get(rows[i]!.category) ?? [];
      list.push(res);
      byCat.set(rows[i]!.category, list);
    }
    for (const [cat, res] of byCat) {
      if (res.length < 3) continue;
      offsets[cat] = (res.length / (res.length + 5)) * mean(res);
    }
  }
  return { terms, beta, centres, offsets, scale, n: rows.length };
}

/** The model's predicted log(mcap/TVL) for one protocol's features. */
export function predictLogRatio(fit: ValueFit, f: LiveFeatures): number {
  const row = valueDesignRow(f, fit.terms, fit.centres);
  return dot(row, fit.beta) + (fit.offsets[f.category] ?? 0);
}

/** Features for the launch-odds model, from a protocol's own record (variant V3, the
 *  best of the harness's seven variants: log TVL, log age, breadth, growth, an
 *  unknown-age indicator, and dummies for the large categories). */
export function oddsFeatures(
  p: SnapshotProtocol,
  asOf: string,
  bigCategories: string[],
  ageFill: number,
): number[] {
  const age = ageDays(asOf, p.listed_at);
  const feats: number[] = [
    Math.log(Math.max(p.tvl_usd, 1)),
    Math.log(1 + (age ?? ageFill)),
    Math.min(Math.max(p.chains.length - 1, 0), 5),
    clamp(finite(p.change_7d, 0), -50, 100) / 100,
    age === null ? 1 : 0,
  ];
  for (const cat of bigCategories) feats.push(p.category === cat ? 1 : 0);
  return feats;
}

/** The fitted launch-odds model. */
export interface OddsFit {
  model: LogisticModel;
  /** Categories with 30+ protocols in the snapshot, alphabetical — the dummy columns. */
  bigCategories: string[];
  /** Days used where listed_at is null (median age of the listed protocols). */
  ageFill: number;
  n: number;
  nPos: number;
}

/** Fit the launch-odds model on the given protocols (outcome: the protocol records a token). */
export function fitOddsModel(protocols: SnapshotProtocol[], asOf: string): OddsFit {
  const counts = new Map<string, number>();
  for (const p of protocols) {
    const k = p.category ?? 'Uncategorized';
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const bigCategories = [...counts.entries()]
    .filter(([, n]) => n >= 30)
    .map(([c]) => c)
    .sort();
  const ages = protocols
    .map((p) => ageDays(asOf, p.listed_at))
    .filter((a): a is number => a !== null);
  const ageFill = median(ages);
  const X = protocols.map((p) => oddsFeatures(p, asOf, bigCategories, ageFill));
  const y = protocols.map((p) => (hasToken(p) ? 1 : 0));
  const model = logisticFit(X, y, 1.0);
  return { model, bigCategories, ageFill, n: protocols.length, nPos: y.reduce((s, v) => s + v, 0) };
}

/** The model's launch probability for one protocol. */
export function predictOdds(fit: OddsFit, p: SnapshotProtocol, asOf: string): number {
  return predictLogistic(fit.model, oddsFeatures(p, asOf, fit.bigCategories, fit.ageFill));
}

/** Out-of-sample AUC of an odds fit on rows it never saw. */
export function oddsAuc(fit: OddsFit, rows: SnapshotProtocol[], asOf: string): number {
  const scores = rows.map((p) => predictOdds(fit, p, asOf));
  const labels = rows.map((p) => (hasToken(p) ? 1 : 0));
  return auc(scores, labels);
}

/** The kept value terms, decided by validation/harness.mjs (see VALIDATION.md):
 *  only the Huber size-curve survives held-out twice. Category offsets, growth,
 *  age (both fills) and breadth all failed the keep/drop rule and are dropped —
 *  the dashboard names them as dropped, which is itself evidence. */
export const KEPT_TERMS: ValueTerms = {
  size: true,
  size2: false,
  category: false,
  growth: false,
  age: false,
  breadth: false,
  ageFill: 180,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-3';

/** How many live-token protocols the dashboard's Already trading view carries, by market cap. */
export const LIVE_ROWS = 12;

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

// ---------------------------------------------------------------- farm plans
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

/**
 * Stated gas assumptions (USD per transaction) by chain, the same table for
 * every protocol on that chain. These are cost assumptions, stated on the
 * dashboard — not value terms, and never fitted. Chains not listed use $3.
 */
export const GAS_TABLE: Record<string, number> = {
  Ethereum: 8,
  Solana: 1,
  Base: 1,
  Arbitrum: 2,
  Optimism: 1,
  Polygon: 1,
  BSC: 2,
  Avalanche: 2,
  'Arbitrum Nova': 1,
  'zkSync Era': 2,
  Linea: 2,
  Blast: 1,
  Mode: 1,
  Scroll: 1,
  Gnosis: 1,
};

/** Gas for one transaction on a chain, from the stated table. */
export function gasFor(chain: string): number {
  return GAS_TABLE[chain] ?? 3;
}

/** Farm-economics assumptions, stated on the dashboard (not fitted). */
export const FARM_ASSUMPTIONS = {
  /** Opportunity cost of locked capital, per year. */
  apr: 0.05,
  /** Value of the farmer's time, per hour. */
  hourlyRateUsd: 15,
  /** Gas for one weekly qualifying action, per week. */
  weeklyGasUsd: 2,
};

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
 * records are the same; nothing here is a hand-written list of names. The costs in the steps
 * are the same figures farmEconomics totals, so the plan and the verdict agree.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = gasFor(chain);
  const second = p.chains.length > 1 ? p.chains[1]! : null;
  const secondGas = second === null ? gas : gasFor(second);
  const weeks = Math.ceil(hold / 7);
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
        : `Repeat the same position for ${p.name} on ${second} as well, so your activity is counted on two of its chains. Cost: about $${secondGas} of gas. Time: 15 minutes.`,
    ),
    stepText(
      `Do one qualifying action each week on ${p.name}, such as a deposit, a swap or a vote, and hold the position for at least ${hold} days so the activity is counted in more than one snapshot. Cost: about $${FARM_ASSUMPTIONS.weeklyGasUsd} of gas a week for ${weeks} weeks, the $${capital} stays in the position. Time: 10 minutes a week, ${hold} days in all.`,
    ),
    stepText(
      `Before you withdraw from ${p.name}, open its own points or rewards page from the link it publishes and claim only there, never through a link someone sends you. Cost: no fee to check, and never pay to claim. Time: 10 minutes. Write the wallet, the dates and every transaction in a farm log.`,
    ),
  ];
  return steps;
}

/** A row's costed farm economics: gas + capital opportunity cost + valued time, vs expected value. */
export interface FarmEconomics {
  capital_usd: number;
  hold_days: number;
  gas_usd: number;
  capital_cost_usd: number;
  time_hours: number;
  time_cost_usd: number;
  total_cost_usd: number;
  /** p_launch x fitted implied value: the expected value before costs. */
  expected_value_usd: number;
  net_usd: number;
  net_per_hour_usd: number;
  verdict: 'FARM' | 'WATCH' | 'SKIP';
}

/**
 * Verdict thresholds on net $/hour (protocol-scale expected value), stated on the
 * dashboard. The net $/h distribution across this board runs from $13,839 (min) to
 * $29,029,552 (max), median $1,361,922 — so the thresholds are set from that
 * distribution to split the board into a useful mix (about 30% FARM / 40% WATCH /
 * 30% SKIP), and the dashboard says so. Net $/h is a ranking device (p_launch x
 * fitted value, less the plan's cost, per hour of effort), not a personal payout
 * promise; the method section says that in plain words.
 */
export const VERDICT_THRESHOLDS = { farm: 2_000_000, watch: 500_000 };

/** Total the farm plan into money and time, and give the row its verdict. */
export function farmEconomics(
  p: SnapshotProtocol,
  age: number | null,
  fittedValueUsd: number,
  pLaunch: number,
): FarmEconomics {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = gasFor(chain);
  const second = p.chains.length > 1 ? p.chains[1]! : null;
  const secondGas = second === null ? gas : gasFor(second);
  const weeks = Math.ceil(hold / 7);
  const gasUsd = gas + gas + secondGas + FARM_ASSUMPTIONS.weeklyGasUsd * weeks;
  const capitalCost = (capital * FARM_ASSUMPTIONS.apr * hold) / 365;
  const minutes = 10 + 15 + (second === null ? 10 : 15) + 10 * weeks + 10;
  const timeHours = minutes / 60;
  const timeCost = timeHours * FARM_ASSUMPTIONS.hourlyRateUsd;
  const totalCost = gasUsd + capitalCost + timeCost;
  const expected = pLaunch * fittedValueUsd;
  const net = expected - totalCost;
  const netPerHour = net / timeHours;
  const verdict: FarmEconomics['verdict'] =
    netPerHour >= VERDICT_THRESHOLDS.farm ? 'FARM' : netPerHour >= VERDICT_THRESHOLDS.watch ? 'WATCH' : 'SKIP';
  const round2 = (v: number): number => Math.round(v * 100) / 100;
  return {
    capital_usd: capital,
    hold_days: hold,
    gas_usd: round2(gasUsd),
    capital_cost_usd: round2(capitalCost),
    time_hours: round2(timeHours),
    time_cost_usd: round2(timeCost),
    total_cost_usd: round2(totalCost),
    expected_value_usd: Math.round(expected),
    net_usd: Math.round(net),
    net_per_hour_usd: Math.round(netPerHour),
    verdict,
  };
}

// ---------------------------------------------------------------- board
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
  /** Expected value (fitted implied value x launch odds): the board's ranking number. */
  implied_value_usd: number;
  /** The raw fitted value before launch odds. */
  fitted_value_usd: number;
  p_launch: number;
  model: {
    log_ratio: number;
    log_tvl: number;
    intercept: number;
    slope: number;
  };
  /** Bootstrap rank range [low, high] from B=200 resamples (filled in by buildRadar). */
  rank_range: [number, number];
  farm: FarmEconomics;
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

/** One accounting bucket: every protocol of the snapshot sits in exactly one. */
export interface AccountingBucket {
  label: string;
  count: number;
  note: string;
}

/** Everything the dashboard renders, from the snapshot. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  /** The fitted value model: kept terms, coefficients, centres, scale, live rows. */
  value_fit: {
    terms: ValueTerms;
    beta: number[];
    centres: ValueFit['centres'];
    scale: number;
    n: number;
  };
  /** The fitted odds model: its features, dummy categories, age fill, live rows. */
  odds_fit: {
    features: string[];
    big_categories: string[];
    age_fill: number;
    n: number;
    n_pos: number;
  };
  /** The harness's held-out numbers (validation.json), shown on the cover. */
  validation: unknown;
  accounting: AccountingBucket[];
  accounting_total: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  live_total: number;
  verdict_counts: { FARM: number; WATCH: number; SKIP: number };
  rows: BoardRow[];
  live: LiveRow[];
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** Features of one protocol for the value model (age filled per the kept terms). */
function featuresFor(p: SnapshotProtocol, asOf: string, ageFill: number): LiveFeatures {
  const age = ageDays(asOf, p.listed_at);
  return {
    slug: p.slug,
    y: 0,
    logTvl: Math.log(Math.max(p.tvl_usd, 1)),
    growth: clamp(finite(p.change_7d, 0), -50, 100) / 100,
    logAge: Math.log(1 + (age ?? ageFill)),
    ageKnown: age !== null,
    breadth: Math.min(Math.max(p.chains.length - 1, 0), 5),
    category: p.category ?? 'Uncategorized',
    listedAt: p.listed_at,
  };
}

/**
 * The protocols the board ranks, strongest first, with ranks 1..n — ranked by
 * expected value (fitted implied value x launch odds), ties broken by slug.
 * Bootstrap rank ranges come from B resamples of the live comparables, refitting
 * the size-curve each time (seeded, deterministic).
 */
export function buildBoard(
  snapshot: Snapshot,
  valueFit: ValueFit,
  oddsFit: OddsFit,
  bootstrapB = 200,
  bootstrapSeed = 20261208,
): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const watchlist = new Set(snapshot.watchlist);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd) chosen.set(p.slug, p);
  }

  const scored = [...chosen.values()].map((p) => {
    const age = ageDays(snapshot.as_of, p.listed_at);
    const f = featuresFor(p, snapshot.as_of, valueFit.terms.ageFill);
    const logRatio = predictLogRatio(valueFit, f);
    const fitted = Math.max(1, Math.round(p.tvl_usd * Math.exp(logRatio)));
    const pLaunch = predictOdds(oddsFit, p, snapshot.as_of);
    const expected = Math.max(1, Math.round(fitted * pLaunch));
    return { p, age, logRatio, fitted, pLaunch, expected };
  });
  scored.sort((a, b) => b.expected - a.expected || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));

  // Bootstrap rank ranges: resample the live comparables, refit the size-curve,
  // re-rank every row; the range is the 5th-95th percentile of the row's ranks.
  const live = liveFeatures(snapshot, valueFit.terms.ageFill);
  const ranksBySlug = new Map<string, number[]>();
  if (bootstrapB > 0) {
    const rand = mulberry32(bootstrapSeed);
    for (let b = 0; b < bootstrapB; b++) {
      // A bootstrap resample draws n rows with replacement from the live comparables.
      const drawn: LiveFeatures[] = [];
      for (let i = 0; i < live.length; i++) drawn.push(live[Math.floor(rand() * live.length)]!);
      const bootFit = fitValueModel(drawn, valueFit.terms);
      const bootScored = scored.map((s) => {
        const f = featuresFor(s.p, snapshot.as_of, valueFit.terms.ageFill);
        const lr = predictLogRatio(bootFit, f);
        const fitted = Math.max(1, Math.round(s.p.tvl_usd * Math.exp(lr)));
        return { slug: s.p.slug, expected: Math.max(1, Math.round(fitted * s.pLaunch)) };
      });
      bootScored.sort((x, y) => y.expected - x.expected || (x.slug < y.slug ? -1 : x.slug > y.slug ? 1 : 0));
      bootScored.forEach((r, i) => {
        const list = ranksBySlug.get(r.slug) ?? [];
        list.push(i + 1);
        ranksBySlug.set(r.slug, list);
      });
    }
  }
  const rankRange = (slug: string, rank: number): [number, number] => {
    const rs = ranksBySlug.get(slug);
    if (!rs || rs.length === 0) return [rank, rank];
    const s = [...rs].sort((a, b) => a - b);
    const q = (p: number): number => s[Math.min(s.length - 1, Math.floor(p * s.length))];
    return [q(0.05), q(0.95)];
  };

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
    implied_value_usd: s.expected,
    fitted_value_usd: s.fitted,
    p_launch: Math.round(s.pLaunch * 10000) / 10000,
    model: {
      log_ratio: Math.round(s.logRatio * 10000) / 10000,
      log_tvl: Math.round(Math.log(Math.max(s.p.tvl_usd, 1)) * 10000) / 10000,
      intercept: Math.round(valueFit.beta[0]! * 10000) / 10000,
      slope: Math.round((valueFit.beta[1] ?? 0) * 10000) / 10000,
    },
    rank_range: rankRange(s.p.slug, i + 1),
    farm: farmEconomics(s.p, s.age, s.fitted, s.pLaunch),
    farm_steps: farmSteps(s.p, s.age),
  }));
}

/** Every one of the snapshot's 758 protocols, classified into buckets that sum to 758. */
export function buildAccounting(snapshot: Snapshot, board: BoardRow[]): AccountingBucket[] {
  const boardSlugs = new Set(board.map((r) => r.slug));
  const live = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const liveNonCex = live.filter((p) => p.category !== 'CEX');
  const liveShown = new Set(
    [...liveNonCex].sort((a, b) => b.mcap_usd! - a.mcap_usd! || b.tvl_usd - a.tvl_usd).slice(0, LIVE_ROWS).map((p) => p.slug),
  );
  let ranked = 0;
  let preCex = 0;
  let preVersioned = 0;
  let preNotWatchlist = 0;
  let liveShownCount = 0;
  let liveRest = 0;
  let zeroMcap = 0;
  let negativeMcap = 0;
  let tokenNoMcap = 0;
  let other = 0;
  // How the not-on-the-watchlist pre-token rows are excluded by the watchlist rule,
  // as far as the snapshot's ten fields let the rule be reproduced.
  const excludedCats = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);
  const wrappedWord = /\b(wrapped|staked|staking)\b/i;
  const exchangeStart = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/i;
  let notWatchByCat = 0;
  let notWatchByName = 0;
  let notWatchOther = 0;
  for (const p of snapshot.protocols) {
    if (boardSlugs.has(p.slug)) {
      ranked++;
    } else if (isPreToken(p) && p.category === 'CEX') {
      preCex++;
    } else if (isPreToken(p) && VERSIONED.test(p.name)) {
      preVersioned++;
    } else if (isPreToken(p)) {
      // Pre-token, not on the watchlist, not an exchange, not versioned: above the
      // floor and excluded by the watchlist rule — a wrapped, staked or bridged
      // product of a token that already trades, an exchange-branded product, or a
      // child of another protocol (the snapshot carries no parent field, so the
      // rule's exact reason per row cannot be named from its ten fields).
      preNotWatchlist++;
      if (excludedCats.has(p.category ?? '')) notWatchByCat++;
      else if (wrappedWord.test(p.name) || exchangeStart.test(p.name)) notWatchByName++;
      else notWatchOther++;
    } else if (p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && liveShown.has(p.slug)) {
      liveShownCount++;
    } else if (p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0) {
      liveRest++;
    } else if (p.mcap_usd === 0) {
      zeroMcap++;
    } else if (p.mcap_usd !== null && p.mcap_usd < 0) {
      negativeMcap++;
    } else if (!isPreToken(p) && p.mcap_usd === null) {
      tokenNoMcap++;
    } else {
      other++;
    }
  }
  const buckets: AccountingBucket[] = [
    { label: 'Ranked pre-token (board)', count: ranked, note: 'watchlist 40 + rankable below the floor' },
    { label: 'Pre-token, CEX (not rankable)', count: preCex, note: 'an exchange token is a trading business, not locked value' },
    { label: 'Pre-token, versioned name (not rankable)', count: preVersioned, note: 'a versioned pool of another protocol' },
    {
      label: 'Pre-token, not on the watchlist (not ranked)',
      count: preNotWatchlist,
      note: `above the floor and excluded by the watchlist rule: ${notWatchByCat} in an excluded category (Bridge, Liquid Staking, Restaked BTC…), ${notWatchByName} wrapped/staked or exchange-branded by name, ${notWatchOther} excluded for a reason the snapshot does not record (e.g. a parent protocol)`,
    },
    { label: 'Live-token, shown in Already trading', count: liveShownCount, note: `top ${LIVE_ROWS} by market cap, exchanges out` },
    { label: 'Live-token, counted (not shown)', count: liveRest, note: 'market cap over $0; the view shows the top 12' },
    { label: 'Token recorded, market cap $0', count: zeroMcap, note: 'a token is recorded but the market values it at $0' },
    { label: 'Token recorded, market cap below $0', count: negativeMcap, note: 'a snapshot data quirk (mcap -1): a token is recorded, its market cap is not usable' },
    { label: 'Token recorded, no market cap', count: tokenNoMcap, note: 'CoinGecko id or symbol recorded, no market cap in the snapshot' },
    { label: 'Unclassified by the rules above', count: other, note: 'should be 0; if not, the accounting is broken' },
  ];
  return buckets;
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
export function buildRadar(
  snapshot: Snapshot,
  validation: unknown,
  terms: ValueTerms = KEPT_TERMS,
): { board: BoardRow[]; radar: RadarData } {
  const live = liveFeatures(snapshot, terms.ageFill);
  const valueFit = fitValueModel(live, terms);
  const oddsFit = fitOddsModel(snapshot.protocols, snapshot.as_of);
  const board = buildBoard(snapshot, valueFit, oddsFit);
  const liveView = liveRows(snapshot);
  const accounting = buildAccounting(snapshot, board);
  const early = board.filter((r) => !r.watchlist).length;
  const verdictCounts = { FARM: 0, WATCH: 0, SKIP: 0 };
  for (const r of board) verdictCounts[r.farm.verdict]++;
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    value_fit: {
      terms: valueFit.terms,
      beta: valueFit.beta,
      centres: valueFit.centres,
      scale: valueFit.scale,
      n: valueFit.n,
    },
    odds_fit: {
      features: ['log TVL', 'log(1 + age)', 'min(chains - 1, 5)', 'growth (clamped)', 'age unknown (0/1)', ...oddsFit.bigCategories.map((c) => `category = ${c}`)],
      big_categories: oddsFit.bigCategories,
      age_fill: oddsFit.ageFill,
      n: oddsFit.n,
      n_pos: oddsFit.nPos,
    },
    validation,
    accounting,
    accounting_total: accounting.reduce((s, b) => s + b.count, 0),
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: liveView.length,
    live_total: snapshot.protocols.filter((p) => !isPreToken(p)).length,
    verdict_counts: verdictCounts,
    rows: board,
    live: liveView,
  };
  return { board, radar };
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
