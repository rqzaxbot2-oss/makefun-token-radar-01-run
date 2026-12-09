// The token radar's model: a sealed snapshot of the protocol universe in, a ranked board out.
//
// The board covers every slug on the snapshot's watchlist (the floor, never the ceiling) and adds the
// pre-token protocols the floor leaves out, because the radar's job is to find them before they launch.
// A protocol is pre-token when its record carries no token (no market cap, no CoinGecko id, no symbol);
// the protocols whose token already trades are kept apart and shown as the market's own prices.
//
// Every constant below is either dimensionless or derived from the snapshot itself. The multiple is not a
// hand-picked table and not even a flat per-category median: it is a curve fitted to the protocols whose token
// already trades, and it is scored out of sample (see fit.ts and the validation block the page shows).
//
//   ln(ratio)   = a + b * (ln tvl - mean ln tvl) + offset(cat)      Huber fit over the live protocols
//   mul(tvl,cat)= exp(that line), pulled toward the market median and never past a third or three times it
//   base        = tvl_usd * mul(tvl, cat)
//   momentum    = 1 + MOMENTUM_WEIGHT * clamp(change_7d, -CAP, +CAP)/100      (1 when unreported)
//   seasoning   = SEASONING_FLOOR + (1 - SEASONING_FLOOR) * min(age, SPEED_DATING)/SPEED_DATING
//   breadth     = 1 + BREADTH_STEP * min(chains - 1, BREADTH_CAP)              (one chain is the base case)
//   implied     = round(base * momentum * seasoning * breadth)
//
// Seasoning rewards a protocol that has run for years without a token: longer history is real, audited
// volume, and a launch that the market can price. Breadth rewards TVL that lives on more than one chain.
// Momentum is symmetric but capped, because a one-week move is a signal, not a valuation.

import { crossValidate, extraChecks, fitCurve, predictRatio, type ExtraChecks, type Fit, type Sample, type Validation } from './fit.ts';
import { fitOdds, predictOdds, validateOdds, type OddsFit, type OddsSample, type OddsValidation } from './odds.ts';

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

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'radar-6 / size curve + fitted odds';

export const MODEL = {
  min_samples: 4,
  shrink_samples: 4,
  ratio_floor: 0.01,
  ratio_ceiling: 30,
  sample_cap: 5,
  multiple_floor_of_market: 1 / 3,
  multiple_ceiling_of_market: 3,
  momentum_weight: 0.55,
  momentum_cap: 45,
  seasoning_floor: 0.72,
  speed_dating_days: 1095,
  unknown_age_days: 400,
  breadth_step: 0.05,
  breadth_cap: 3,
  live_tvl_floor: 5_000_000,
  /** Huber's cut-off on the log residual, and the number of reweighting passes the fit runs. */
  huber_delta: 0.6,
  huber_iterations: 12,
  /** Folds of the cross-validation the page reports. */
  cv_folds: 5,
  /** How hard a category's launch rate is pulled toward the whole-market rate, and what a token drop gives holders. */
  odds_shrink: 4,
  airdrop_share: 0.06,
  deposit_usd: 1_000,
  /** How many times the curve is refitted on resampled live protocols to put a band around each rank. */
  bootstrap_resamples: 200,
  bootstrap_seed: 20261206
};

export interface Ratio {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  ratio: number;
  listed_at: string | null;
  chains: string[];
}

export interface SectorStat {
  category: string;
  samples: number;
  raw_median: number | null;
  multiple: number;
  basis: 'sector' | 'shrunk' | 'market';
  multiple_low: number;
  multiple_high: number;
  /** The curve's tilt for this category, as a multiplier: exp(offset). */
  offset: number;
  tvl_sum: number;
  members: Ratio[];
}

export interface Decomposition {
  base_usd: number;
  /** The multiple the curve gives this protocol's TVL, after its category's offset. */
  sector_multiple: number;
  sector_multiple_low: number;
  sector_multiple_high: number;
  /** The plain category median and offset factor, kept so the page can show both sides of the model. */
  flat_multiple: number;
  sector_offset: number;
  sector_basis: SectorStat['basis'];
  sector_samples: number;
  /** The launch base rate of the row's category, and what it does to the value. */
  launch_odds: number;
  expected_value_usd: number;
  pro_rata_usd: number;
  /** Everything the curve does not touch, kept so a bootstrap can reprice a row without refitting it twice. */
  scale_multiplier: number;
  momentum_multiplier: number;
  seasoning_multiplier: number;
  breadth_multiplier: number;
  age_days: number | null;
}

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
  age_days: number | null;
  on_watchlist: boolean;
  below_floor: boolean;
  implied_value_usd: number;
  implied_low_usd: number;
  implied_high_usd: number;
  /** The band the row's place sits in when the curve is refitted on resampled live protocols. */
  rank_p10: number;
  rank_p90: number;
  launch_odds: number;
  expected_value_usd: number;
  pro_rata_usd: number;
  decomposition: Decomposition;
  driver: string;
  plan_gas_low_usd: number;
  plan_gas_high_usd: number;
  plan_gas_transactions: number;
  plan_hold_days: number;
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  ratio: number;
}

export interface SetAsideRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  why: string;
}

/** How often a category's protocols end up with a token, measured on the snapshot's own records. */
export interface Odds {
  category: string;
  live: number;
  pre: number;
  odds: number;
}

/**
 * The launch odds of a category: of the protocols tracked in it, the share whose record carries a token,
 * pulled toward the whole-market share by n/(n+shrink) so a category with three records is not a coin flip.
 * A base rate, not a forecast about one protocol, and the page says so.
 */
export function measureOdds(snapshot: Snapshot): { base_rate: number; odds: Map<string, Odds> } {
  const byCategory = new Map<string, { live: number; pre: number }>();
  let live = 0;
  let pre = 0;
  for (const p of snapshot.protocols) {
    const key = p.category ?? '(uncategorised)';
    const entry = byCategory.get(key) ?? { live: 0, pre: 0 };
    if (isPreToken(p)) {
      entry.pre += 1;
      pre += 1;
    } else {
      entry.live += 1;
      live += 1;
    }
    byCategory.set(key, entry);
  }
  const baseRate = live + pre === 0 ? 0.5 : live / (live + pre);
  const odds = new Map<string, Odds>();
  for (const [category, entry] of byCategory) {
    const n = entry.live + entry.pre;
    const shrunk = (entry.live + MODEL.odds_shrink * baseRate) / (n + MODEL.odds_shrink);
    odds.set(category, { category, live: entry.live, pre: entry.pre, odds: shrunk });
  }
  return { base_rate: baseRate, odds };
}

export interface Radar {
  model_version: string;
  as_of: string;
  floor_usd: number;
  counts: { protocols: number; pre_token: number; live: number; watchlist: number; board: number; below_floor: number };
  model: typeof MODEL;
  market_median: number;
  base_rate: number;
  odds: Odds[];
  odds_model: OddsValidation | null;
  curve: { features: number; coefficients: number[]; means: number[]; delta: number; iterations: number; samples: number };
  validation: Validation;
  validation_alternatives: Validation[];
  checks: ExtraChecks | null;
  bootstrap: { resamples: number; seed: number; top10_stability: number };
  sectors: SectorStat[];
  rows: BoardRow[];
  live: LiveRow[];
  set_aside: SetAsideRow[];
  /** Keys of every protocol the snapshot records no token for, so the page can tell them apart. */
  pre_token_keys: string[];
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

// A record that carries no token is not a promise of a launch: some of these are wrapped, staked or
// bridged products of a token that already trades, and some are exchange venues. The house watchlist
// rule sets those aside, and the board does too — they are listed, never ranked, and a watchlist slug is
// never set aside whatever its name looks like.
const TOKEN_ADJACENT_CATEGORY = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX'
]);

const EXCHANGE_PREFIX = /^(binance|coinbase|bybit|kraken|bitget|okx|bitfinex|gemini)\b/i;
const PRODUCT_WORD = /\b(wrapped|staked|staking|restaked|bridged)\b/i;
const VERSION_MARKER = /\s(v\d+(\.\d+)?|\d+\.\d+)$/i;
const KNOWN_WRAPPED = /^(wbtc|weth|usdt0|usdc\.e|wsteth|wbeth|reth|cbbtc|tbtc|binance-bitcoin|coinbase-bridge)$/;

/** Why a record is set aside if it looks like a product rather than a launch candidate, else null. */
export function setAsideReason(p: SnapshotProtocol): string | null {
  if (p.category !== null && TOKEN_ADJACENT_CATEGORY.has(p.category)) {
    return `records no token, but its category (${p.category}) is a venue or a product of a token that already trades`;
  }
  if (KNOWN_WRAPPED.test(p.slug)) return 'records no token, but the slug is a wrapped or bridged version of a token that already trades';
  if (PRODUCT_WORD.test(p.name)) return 'records no token, but the name says it is a wrapped or staked product of one that trades';
  if (VERSION_MARKER.test(p.name)) return 'records no token, but the name carries a version marker of a protocol that already trades';
  if (EXCHANGE_PREFIX.test(p.name)) return 'records no token, but the name is an exchange venue rather than a protocol to farm';
  return null;
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('snapshot: not JSON');
  }
  const doc = raw as Partial<Snapshot>;
  if (!doc || typeof doc !== 'object') throw new Error('snapshot: not an object');
  if (typeof doc.as_of !== 'string') throw new Error('snapshot: as_of is not a string');
  if (!Array.isArray(doc.protocols)) throw new Error('snapshot: protocols is not an array');
  if (!Array.isArray(doc.watchlist)) throw new Error('snapshot: watchlist is not an array');
  for (const p of doc.protocols as SnapshotProtocol[]) {
    if (!p || typeof p.slug !== 'string' || typeof p.name !== 'string') throw new Error('snapshot: a protocol has no slug or name');
    if (!Number.isFinite(p.tvl_usd)) throw new Error(`snapshot: ${p.slug} has no tvl_usd`);
    if (!Array.isArray(p.chains)) throw new Error(`snapshot: ${p.slug} has no chains`);
  }
  return {
    as_of: doc.as_of,
    source: typeof doc.source === 'string' ? doc.source : '',
    floor_usd: Number(doc.floor_usd) || 0,
    protocols: doc.protocols as SnapshotProtocol[],
    watchlist: (doc.watchlist as unknown[]).filter((s): s is string => typeof s === 'string')
  };
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

/** The value at quantile q (0..1) of a sample, linearly interpolated: the band the median sits inside. */
const quantile = (xs: number[], q: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  if (s.length === 0) return 0;
  const at = (s.length - 1) * clamp(q, 0, 1);
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return lo === hi ? s[lo]! : s[lo]! + (s[hi]! - s[lo]!) * (at - lo);
};

/**
 * Pull a multiple toward the market median in log space, bounded asymptotically by a third and three times
 * it. tanh is what makes the bound soft: one sample still moves a sector, but never onto a flat ceiling.
 */
const squash = (raw: number, marketMedian: number): number => {
  if (!(raw > 0) || !(marketMedian > 0)) return marketMedian;
  const k = Math.log(MODEL.multiple_ceiling_of_market);
  const t = Math.log(raw / marketMedian);
  return marketMedian * Math.exp(k * Math.tanh(t / k));
};

export function ageInDays(listedAt: string | null, asOf: string): number | null {
  if (listedAt === null) return null;
  const then = Date.parse(`${listedAt}T00:00:00Z`);
  const now = Date.parse(`${asOf}T00:00:00Z`);
  if (!Number.isFinite(then) || !Number.isFinite(now)) return null;
  return Math.max(0, Math.round((now - then) / 86_400_000));
}

/** Every live-token protocol's market cap per dollar of TVL, and the per-category medians. */
export function measureSectors(snapshot: Snapshot): { market_median: number; sectors: Map<string, SectorStat>; samples: Sample[] } {
  const samples: Ratio[] = [];
  for (const p of snapshot.protocols) {
    if (isPreToken(p)) continue;
    if (!p.mcap_usd || p.mcap_usd <= 0) continue;
    if (!(p.tvl_usd >= MODEL.live_tvl_floor)) continue;
    // A sub-protocol's record carries its parent's market cap (a V2, a bridge, a staked receipt), so it
    // is not a sample of what a whole protocol is worth: skip it rather than let it price a sector.
    if (VERSION_MARKER.test(p.name) || PRODUCT_WORD.test(p.name) || EXCHANGE_PREFIX.test(p.name)) continue;
    const raw = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(raw) || raw < MODEL.ratio_floor || raw > MODEL.ratio_ceiling) continue;
    // Winsorise: one $20B protocol carrying a $1B market cap must not drag a sector's median with it.
    const ratio = Math.min(raw, MODEL.sample_cap);
    samples.push({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, ratio, listed_at: p.listed_at, chains: p.chains });
  }
  const marketMedian = samples.length > 0 ? median(samples.map((s) => s.ratio)) : 0.2;
  const byCategory = new Map<string, Ratio[]>();
  for (const s of samples) {
    const key = s.category ?? '(uncategorised)';
    const list = byCategory.get(key);
    if (list === undefined) byCategory.set(key, [s]);
    else list.push(s);
  }
  const sectors = new Map<string, SectorStat>();
  for (const [category, members] of byCategory) {
    const n = members.length;
    const rawMedian = median(members.map((m) => m.ratio));
    const ratios = members.map((m) => m.ratio);
    let multiple: number;
    let multipleLow: number;
    let multipleHigh: number;
    let basis: SectorStat['basis'];
    const shrink = (value: number): number => (n * value + MODEL.shrink_samples * marketMedian) / (n + MODEL.shrink_samples);
    if (n >= MODEL.min_samples) {
      multiple = rawMedian;
      multipleLow = quantile(ratios, 0.25);
      multipleHigh = quantile(ratios, 0.75);
      basis = 'sector';
    } else {
      multiple = shrink(rawMedian);
      multipleLow = shrink(quantile(ratios, 0.25));
      multipleHigh = shrink(quantile(ratios, 0.75));
      basis = 'shrunk';
    }
    // Squash toward the market median in log space rather than clamping: a hard clamp would flatten every
    // rich sector onto the same ceiling and the board would stop telling them apart.
    multiple = squash(multiple, marketMedian);
    multipleLow = squash(multipleLow, marketMedian);
    multipleHigh = squash(multipleHigh, marketMedian);
    if (multipleHigh < multipleLow) multipleHigh = multipleLow;
    sectors.set(category, {
      category,
      samples: n,
      raw_median: rawMedian,
      multiple,
      multiple_low: multipleLow,
      multiple_high: multipleHigh,
      offset: 1,
      basis,
      tvl_sum: members.reduce((a, m) => a + m.tvl_usd, 0),
      members: [...members].sort((a, b) => b.tvl_usd - a.tvl_usd)
    });
  }
  const fitSamples: Sample[] = samples.map((s) => ({
    slug: s.slug,
    name: s.name,
    category: s.category,
    tvl: s.tvl_usd,
    ratio: s.ratio,
    age_days: ageInDays(s.listed_at, snapshot.as_of),
    chains: s.chains.length
  }));
  return { market_median: marketMedian, sectors, samples: fitSamples };
}

/**
 * The fitted curve plus the out-of-sample numbers the page quotes. The kit of columns is chosen by the same
 * cross-validation it is then reported on: one column (TVL), two (TVL and age), three (and chain breadth), and
 * the one whose held-out AUC is highest wins, because the model's job is to rank, not to hit a level.
 */
export function fitValueCurve(samples: Sample[]): { fit: Fit; validation: Validation; alternatives: Validation[] } {
  const alternatives: Validation[] = [];
  let best: { fit: Fit; validation: Validation } | null = null;
  for (let features = 1; features <= 3; features += 1) {
    const options = { delta: MODEL.huber_delta, iterations: MODEL.huber_iterations, features };
    const validation = crossValidate(samples, MODEL.cv_folds, options);
    alternatives.push(validation);
    if (best === null || validation.auc > best.validation.auc + 1e-9) {
      best = { fit: fitCurve(samples, options), validation };
    }
  }
  return best === null
    ? { fit: fitCurve(samples, { delta: MODEL.huber_delta, iterations: MODEL.huber_iterations, features: 1 }), validation: alternatives[0]!, alternatives }
    : { fit: best.fit, validation: best.validation, alternatives };
}

export interface RankBand {
  p10: number;
  median: number;
  p90: number;
}

export interface Bootstrap {
  resamples: number;
  seed: number;
  bands: Map<string, RankBand>;
  /** How often the rows that make the board's top ten stay there when the fit is refitted on resamples. */
  top10_stability: number;
}

/** A small, seeded generator: the bootstrap must give the same bands on every run of the program. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Refit the curve on resampled live protocols and re-rank the board each time, so the page can say how much
 * a row's place depends on which live protocols happen to be in the snapshot. This measures the uncertainty of
 * the fit, not of the world: it says nothing about a launch happening.
 */
export function bootstrapRanks(
  samples: Sample[],
  rows: { slug: string; tvl: number; age_days: number | null; chains: number; category: string | null; scale: number }[],
  features: number,
  marketMedian: number,
  options: { delta: number; iterations: number },
  resamples: number,
  seed: number
): Bootstrap {
  const random = mulberry32(seed);
  const ranks = new Map<string, number[]>();
  for (const row of rows) ranks.set(row.slug, []);
  const originalTop = new Set([...rows].slice(0, 10).map((r) => r.slug));
  let topTenHits = 0;
  for (let b = 0; b < resamples; b += 1) {
    const drawn: Sample[] = new Array(samples.length);
    for (let i = 0; i < samples.length; i += 1) drawn[i] = samples[Math.floor(random() * samples.length)]!;
    const fit = fitCurve(drawn, { delta: options.delta, iterations: options.iterations, features });
    const scored = rows.map((row) => {
      const ratio = squash(clamp(predictRatio(fit, row), MODEL.ratio_floor, MODEL.ratio_ceiling), marketMedian);
      return { slug: row.slug, implied: Math.max(1, Math.round(row.tvl * ratio * row.scale)), tvl: row.tvl };
    });
    scored.sort((x, y) => y.implied - x.implied || y.tvl - x.tvl || x.slug.localeCompare(y.slug));
    for (let i = 0; i < scored.length; i += 1) {
      ranks.get(scored[i]!.slug)!.push(i + 1);
      if (i < 10 && originalTop.has(scored[i]!.slug)) topTenHits += 1;
    }
  }
  const bands = new Map<string, RankBand>();
  for (const [slug, list] of ranks) {
    const sorted = [...list].sort((x, y) => x - y);
    const at = (q: number): number => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))]!;
    bands.set(slug, { p10: at(0.1), median: at(0.5), p90: at(0.9) });
  }
  return { resamples, seed, bands, top10_stability: originalTop.size === 0 ? 0 : topTenHits / (resamples * originalTop.size) };
}

function sectorFor(category: string | null, marketMedian: number, sectors: Map<string, SectorStat>): SectorStat {
  const key = category ?? '(uncategorised)';
  const found = sectors.get(key);
  if (found !== undefined) return found;
  return {
    category: key,
    samples: 0,
    raw_median: null,
    multiple: marketMedian,
    multiple_low: marketMedian,
    multiple_high: marketMedian,
    offset: 1,
    basis: 'market',
    tvl_sum: 0,
    members: []
  };
}

export function decompose(p: SnapshotProtocol, snapshot: Snapshot, marketMedian: number, sectors: Map<string, SectorStat>, fit: Fit | null, oddsFor: (protocol: SnapshotProtocol) => number): { implied: number; implied_low: number; implied_high: number; parts: Decomposition } {
  const sector = sectorFor(p.category, marketMedian, sectors);
  const launchOdds = oddsFor(p);
  const age = ageInDays(p.listed_at, snapshot.as_of);
  // The curve prices size; the category offset tilts it; the sector median stays on the page as a cross-check.
  // A fit that comes back non-finite on an unseen snapshot falls back to the flat measured median for that row
  // rather than writing a board the gate would refuse.
  const flat = squash(clamp(sector.multiple, MODEL.ratio_floor, MODEL.ratio_ceiling), marketMedian);
  const curved = fit === null ? flat : predictRatio(fit, { tvl: p.tvl_usd, age_days: age, chains: p.chains.length, category: p.category });
  const multiple = Number.isFinite(curved) && curved > 0 ? squash(clamp(curved, MODEL.ratio_floor, MODEL.ratio_ceiling), marketMedian) : flat;
  const rawOffset = fit === null ? 1 : Math.exp(fit.offsets.get(p.category ?? '(uncategorised)') ?? 0);
  const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : 1;
  const base = p.tvl_usd * multiple;
  const growth = p.change_7d === null ? 0 : clamp(p.change_7d, -MODEL.momentum_cap, MODEL.momentum_cap);
  const momentum = 1 + (growth / 100) * MODEL.momentum_weight;
  const seasoningDays = age === null ? MODEL.unknown_age_days : age;
  const seasoning = MODEL.seasoning_floor + (1 - MODEL.seasoning_floor) * clamp(seasoningDays / MODEL.speed_dating_days, 0, 1);
  const breadth = 1 + MODEL.breadth_step * Math.min(Math.max(p.chains.length - 1, 0), MODEL.breadth_cap);
  const scale = momentum * seasoning * breadth;
  const rawImplied = base * scale;
  const implied = Number.isFinite(rawImplied) && rawImplied > 0 ? Math.max(1, Math.min(Math.round(rawImplied), 1e13)) : 1;
  // The band is the category's own spread around the curve, so it widens where the sector disagrees with itself.
  const lowRatio = curved * (sector.multiple > 0 ? sector.multiple_low / sector.multiple : 1);
  const highRatio = curved * (sector.multiple > 0 ? sector.multiple_high / sector.multiple : 1);
  const lowMultiple = Number.isFinite(lowRatio) && lowRatio > 0 ? squash(clamp(lowRatio, MODEL.ratio_floor, MODEL.ratio_ceiling), marketMedian) : multiple;
  const highMultiple = Number.isFinite(highRatio) && highRatio > 0 ? squash(clamp(highRatio, MODEL.ratio_floor, MODEL.ratio_ceiling), marketMedian) : multiple;
  const lowRaw = p.tvl_usd * Math.min(lowMultiple, multiple) * scale;
  const highRaw = p.tvl_usd * Math.max(highMultiple, multiple) * scale;
  const impliedLow = Number.isFinite(lowRaw) && lowRaw > 0 ? Math.max(1, Math.min(Math.round(lowRaw), implied)) : implied;
  const impliedHigh = Number.isFinite(highRaw) && highRaw > 0 ? Math.max(implied, Math.min(Math.round(highRaw), 1e13)) : implied;
  // Value alone does not pay: a launch has to happen, and a drop has to reach the holder. Expected value is
  // the implied value times the category's base rate, and the pro-rata figure is what $1,000 would collect if
  // the launch put its share of that value into a drop split by TVL.
  const expected = Math.round(implied * launchOdds);
  const proRata = Math.round(((MODEL.deposit_usd / Math.max(p.tvl_usd, 1)) * implied * MODEL.airdrop_share) * 100) / 100;
  return {
    implied,
    implied_low: impliedLow,
    implied_high: impliedHigh,
    parts: {
      base_usd: Math.round(base),
      sector_multiple: multiple,
      sector_multiple_low: Math.min(lowMultiple, multiple),
      sector_multiple_high: Math.max(highMultiple, multiple),
      flat_multiple: sector.multiple,
      sector_offset: offset,
      sector_basis: sector.basis,
      sector_samples: sector.samples,
      launch_odds: launchOdds,
      expected_value_usd: expected,
      pro_rata_usd: proRata,
      scale_multiplier: scale,
      momentum_multiplier: momentum,
      seasoning_multiplier: seasoning,
      breadth_multiplier: breadth,
      age_days: age
    }
  };
}

const CHEAP_CHAINS = new Set([
  'Arbitrum', 'Base', 'Optimism', 'Polygon', 'Solana', 'BSC', 'Avalanche', 'Blast', 'Linea', 'Scroll',
  'Mantle', 'Sonic', 'Berachain', 'Unichain', 'Hyperliquid', 'Sui', 'Aptos', 'Tron', 'Gnosis', 'Celo',
  'Ink', 'Mode', 'Zora', 'Metis', 'opBNB', 'World Chain', 'Plume Mainnet', 'Corn', 'Katana'
]);

const GAS = {
  cheap: '0.05 to 0.40 dollars',
  mid: '0.50 to 3 dollars',
  evm: '4 to 15 dollars'
};

/** The same ladder as numbers, so a row can state what its whole plan costs in gas. */
const GAS_NUMBERS = {
  cheap: [0.05, 0.4],
  mid: [0.5, 3],
  evm: [4, 15]
};

const gasNumbersFor = (chain: string): number[] => {
  if (chain === 'Ethereum') return GAS_NUMBERS.evm;
  if (CHEAP_CHAINS.has(chain)) return GAS_NUMBERS.cheap;
  return GAS_NUMBERS.mid;
};

/** What one transaction costs on a chain, stated as a range, from the chain's fee class. */
const gasFor = (chain: string): string => {
  if (chain === 'Ethereum') return GAS.evm;
  if (CHEAP_CHAINS.has(chain)) return GAS.cheap;
  return GAS.mid;
};

/** The dearest chain a protocol lists: what a multi-chain plan pays at least once. */
const dearestGas = (chains: string[]): string => {
  if (chains.includes('Ethereum')) return GAS.evm;
  return chains.length > 0 ? gasFor(chains[0]!) : GAS.mid;
};

/** The gas a whole plan costs, as a low and a high in dollars: two transactions on each chain it names. */
const planGas = (chains: string[]): [number, number] => {
  const named = chains.length > 0 ? chains.slice(0, 3) : ['its main chain'];
  let low = 0;
  let high = 0;
  for (const chain of named) {
    const tier = gasNumbersFor(chain);
    low += tier[0]! * 2;
    high += tier[1]! * 2;
  }
  return [Math.round(low * 100) / 100, Math.round(high * 100) / 100];
};

interface Recipe {
  action: string;
  vehicle: string;
  risk: string;
}

/** Category-aware actions. Keyed by the snapshot's own category strings; a miss takes the default. */
const RECIPES: Record<string, Recipe> = {
  'Liquid Staking': { action: 'mint the liquid staking receipt and keep it in the wallet', vehicle: 'an LST/ receipt token (never a CEX IOUs)', risk: 'depeg of the receipt against its underlying' },
  'Liquid Restaking': { action: 'restake the receipt into one operator set, not all of them', vehicle: 'a restaked receipt with a slashing cap', risk: 'slashing on one operator and withdrawal queues' },
  Restaking: { action: 'delegate stake to a single curated operator first', vehicle: 'the protocol’s own restaked position', risk: 'slashing and operator concentration' },
  'Restaked BTC': { action: 'wrap BTC once and restake the wrapped leg', vehicle: 'a wrapped BTC receipt', risk: 'bridge risk stacked on slashing risk' },
  'Staking Pool': { action: 'stake into the pool and leave the receipt in the wallet', vehicle: 'the pool’s staking receipt', risk: 'validator downtime and the withdrawal queue' },
  Lending: { action: 'supply a stablecoin, then borrow a second asset against it', vehicle: 'the supply market, and a borrow at half the allowed LTV', risk: 'liquidation on a wick and oracle lag' },
  CDP: { action: 'mint the protocol’s dollar against collateral at one third of the allowed ratio', vehicle: 'the CDP position itself', risk: 'collateral drawdown and peg breaks' },
  'Collateral Markets': { action: 'supply collateral and borrow once to prove the loop', vehicle: 'the isolated market for one pair', risk: 'isolated-market liquidity and bad-debt socialisation' },
  Dexs: { action: 'provide a two-sided range around the current price, narrow first', vehicle: 'one concentrated LP position', risk: 'impermanent loss outrunning fees' },
  'Yield Aggregator': { action: 'deposit into the vault and claim rewards on the protocol’s own cadence', vehicle: 'one vault, not the autocompounder of an autocompounder', risk: 'strategy migration and fee drag' },
  Yield: { action: 'lend the asset in the protocol’s own market', vehicle: 'the base market, not a leveraged loop', risk: 'utilisation spikes blocking withdrawals' },
  'Leveraged Farming': { action: 'open one low-leverage loop, never the maximum', vehicle: 'a 1.5x loop, checked daily', risk: 'liquidation cascades in a thin market' },
  'Risk Curators': { action: 'deposit into the curator’s flagship vault and read its allocation first', vehicle: 'one curated vault with a published cap', risk: 'curator discretion and a fee you cannot see' },
  'Onchain Capital Allocator': { action: 'allocate to the strategy with the deepest reported track record', vehicle: 'one strategy, one vault', risk: 'opaque rebalancing and withdrawal gating' },
  RWA: { action: 'mint or subscribe to the smallest permissible tranche', vehicle: 'the permissionless wrapper, if the doors are open', risk: 'transfer restrictions and redemption windows' },
  'Stablecoin Wrapper': { action: 'wrap a small amount and unwrap it once to register both sides', vehicle: 'the wrapper contract', risk: 'wrapper backing and redemption latency' },
  Bridge: { action: 'bridge a small amount across and back, both directions counted', vehicle: 'the canonical route for this chain pair', risk: 'bridge contracts and delayed finality' },
  'Cross Chain Bridge': { action: 'bridge in and out on the two biggest routes', vehicle: 'the native route, never a third-party wrapper', risk: 'message passing and validator sets' },
  'Canonical Bridge': { action: 'bridge a small amount and keep it on the destination chain', vehicle: 'the rollup’s own canonical bridge', risk: 'the seven-day exit window' },
  CEX: { action: 'deposit, trade one round trip, withdraw to a self-custody wallet', vehicle: 'the exchange account, and a hardware wallet for the exit', risk: 'custody, and the exchange’s own token history' },
  Derivatives: { action: 'open a small position on the protocol’s order book and close it', vehicle: 'the order book, not the vault', risk: 'funding costs and thin depth' },
  'Basis Trading': { action: 'run a small delta-neutral basis trade for two funding cycles', vehicle: 'spot plus perp, same size', risk: 'funding flipping and exchange risk' },
  CeDeFi: { action: 'move a small amount through the on-chain leg and back', vehicle: 'the on-chain leg only', risk: 'the custodian behind the yield' },
  Insurance: { action: 'buy the smallest cover policy on a market you already use', vehicle: 'one policy, one season', risk: 'claims assessment and cover caps' },
  Payments: { action: 'route one small payment through the rail both ways', vehicle: 'the channel or the rail itself', risk: 'counterparty liquidity at the exit' },
  Chain: { action: 'bridge in, swap once, and stay for a full epoch', vehicle: 'the native wallet path', risk: 'sequencer liveness and the bridge back' },
  'Governance Incentives': { action: 'deposit into the incentivised pool and vote once', vehicle: 'the incentivised market', risk: 'emission-driven TVL that leaves with the rewards' },
  Farm: { action: 'stake the LP token once and leave it for a full epoch', vehicle: 'the farm, not the autocompounder', risk: 'emission schedules and reward-token price' },
  'Liquidity Manager': { action: 'let the manager run one position for a month', vehicle: 'one vault with published ranges', risk: 'rebalancing cost passed to depositors' },
  'Anchor BTC': { action: 'mint the anchored BTC receipt against BTC collateral', vehicle: 'the anchor position', risk: 'peg and collateral ratio' },
  'Decentralized BTC': { action: 'mint a small amount and hold the receipt', vehicle: 'the mint path with the deepest collateral', risk: 'collateral liquidation at the floor' },
  Indexes: { action: 'mint the index basket and hold it for a rebalance', vehicle: 'the index token', risk: 'rebalancing slippage and basket drift' },
  Privacy: { action: 'move a small amount through the shielded pool and back', vehicle: 'the shielded pool', risk: 'compliance posture and relayer uptime' }
};

const DEFAULT_RECIPE: Recipe = { action: 'deposit a small amount and keep it in the wallet', vehicle: 'the base market', risk: 'smart-contract and liquidity risk' };

function recipeFor(category: string | null): Recipe {
  if (category === null) return DEFAULT_RECIPE;
  return RECIPES[category] ?? DEFAULT_RECIPE;
}

const money = (v: number): string => {
  if (v >= 1e9) return `$${(v / 1e9).toFixed(1)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${Math.round(v)}`;
};

/** The cost and the time a step takes, stated in front of it so a reader sees both at a glance. */
const stamp = (cost: string, time: string, text: string): string => `[${cost} \u00b7 ${time}] ${text}`;

/** The gate takes steps of 20 to 600 characters; a very long protocol name must not push a step past that. */
const fitStep = (text: string): string => (text.length <= 600 ? text : `${text.slice(0, 596)}\u2026`);

/** Six concrete steps: what to do, what it costs, how long it takes. */
export function farmPlan(p: SnapshotProtocol, parts: Decomposition, snapshot: Snapshot): string[] {
  const recipe = recipeFor(p.category);
  const chain = p.chains[0] ?? 'its main chain';
  const other = p.chains.length > 1 ? p.chains[1] : null;
  const size = Math.max(250, Math.min(2_500, Math.round(p.tvl_usd / 100_000)));
  const hold = parts.age_days !== null && parts.age_days > 730 ? 28 : 45;
  const steps: string[] = [];

  steps.push(stamp(gasFor(chain), '10 minutes',
    `Open a wallet on ${chain} and keep at least ${money(size)} in dry powder there: ${recipe.action} on ${p.name} (${p.category ?? 'uncategorised'}, ${money(p.tvl_usd)} TVL, ${p.chains.length} chain${p.chains.length === 1 ? '' : 's'}).`
  ));
  steps.push(stamp(gasFor(chain), '5 minutes',
    `Route the money through ${recipe.vehicle}; one transaction is enough to register the address. Skip any allowance above the amount you deposit, and revoke it after the first successful claim.`
  ));
  steps.push(stamp(dearestGas(p.chains), `${hold} days`,
    `Hold the position ${hold} days without moving it, so at least two weekly snapshots see the same address; what you accept by staying in is ${recipe.risk}.`
  ));
  if (other !== null) {
    steps.push(stamp(gasFor(other), '15 minutes',
      `Repeat a smaller amount on ${other} — ${Math.round(size / 3)} dollars — because the record lists ${p.chains.length} chains and allocation rules usually score each chain separately.`
    ));
  } else {
    steps.push(stamp('0 dollars', '15 minutes a week',
      `Claim rewards, re-add them if the pool still pays, and write down the position value. A single-chain protocol pays the address, not the strategy, so consistency beats size.`
    ));
  }
  steps.push(stamp('0 dollars', '5 minutes',
    p.change_7d === null
      ? `No seven-day change is reported for ${p.name}, so treat the momentum term as zero and size the position as if it were flat; revisit after the next snapshot.`
      : `${p.name} moved ${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(2)}% on TVL in seven days; if that keeps falling while incentives stop, exit — the plan is worth the fee only while TVL is stable.`
  ));
  steps.push(stamp('0 dollars', '10 minutes a month',
    `Keep a one-page log (dates, addresses, amounts, screenshots). A launch allocation usually needs the same address to have held through several snapshots, and a log is the only proof you can produce in the first hour.`
  ));
  return steps.map(fitStep);
}

/** The one figure that moves this row most, in words, so the board says why a protocol sits where it does. */
function driverOf(p: SnapshotProtocol, parts: Decomposition, snapshot: Snapshot, floor: number): string {
  const bits: string[] = [];
  if (parts.sector_basis === 'sector') bits.push(`its sector prices at ${parts.sector_multiple.toFixed(2)}\u00d7 TVL`);
  else bits.push(`its sector has too few live samples, so ${parts.sector_multiple.toFixed(2)}\u00d7 is a shrunk multiple`);
  if (p.change_7d !== null && p.change_7d >= 10) bits.push(`${p.change_7d.toFixed(1)}% weekly growth`);
  if (p.change_7d !== null && p.change_7d <= -10) bits.push(`${p.change_7d.toFixed(1)}% weekly decline`);
  if (parts.age_days !== null && parts.age_days >= 730) bits.push(`${(parts.age_days / 365).toFixed(1)} years without a token`);
  if (p.chains.length >= 4) bits.push(`${p.chains.length} chains`);
  if (p.tvl_usd >= floor) bits.push('above the watchlist floor');
  return bits.join(' \u00b7 ');
}

export function buildRadar(snapshot: Snapshot, options: { flat?: boolean } = {}): Radar {
  const { market_median: marketMedian, sectors, samples } = measureSectors(snapshot);
  // A curve is only used when it comes back finite and sane on this snapshot; otherwise every row is priced by
  // the flat measured median, which is the model that never depended on a fit.
  let curveFit: Fit | null = null;
  let validation: Validation;
  let alternatives: Validation[] = [];
  if (options.flat === true) {
    validation = crossValidate(samples, MODEL.cv_folds, { delta: MODEL.huber_delta, iterations: MODEL.huber_iterations, features: 1 });
  } else try {
    const fitted = fitValueCurve(samples);
    const sane = fitted.fit.beta.every((v) => Number.isFinite(v))
      && Number.isFinite(fitted.validation.auc)
      && Number.isFinite(fitted.validation.curve_mae)
      && fitted.validation.n >= MODEL.cv_folds * 4;
    if (sane) {
      curveFit = fitted.fit;
      validation = fitted.validation;
      alternatives = fitted.alternatives;
    } else {
      validation = crossValidate(samples, MODEL.cv_folds, { delta: MODEL.huber_delta, iterations: MODEL.huber_iterations, features: 1 });
    }
  } catch {
    validation = crossValidate(samples, MODEL.cv_folds, { delta: MODEL.huber_delta, iterations: MODEL.huber_iterations, features: 1 });
  }
  let checks: ExtraChecks | null = null;
  if (curveFit !== null) {
    try {
      const extra = extraChecks(samples, { delta: MODEL.huber_delta, iterations: MODEL.huber_iterations, features: curveFit.features });
      if (Number.isFinite(extra.cohort_miss) && extra.cohort_miss > 0 && Number.isFinite(extra.placebo_mae)) checks = extra;
    } catch { checks = null; }
  }
  const { base_rate: baseRate, odds } = measureOdds(snapshot);
  // The odds are a fitted model when it beats the plain category base rate out of sample, and the base rate
  // otherwise; either way the page quotes which one it used and what its AUC was.
  const oddsSamples: OddsSample[] = snapshot.protocols.map((p) => ({
    slug: p.slug,
    category: p.category,
    tvl: p.tvl_usd,
    age_days: ageInDays(p.listed_at, snapshot.as_of),
    chains: p.chains.length,
    has_token: !isPreToken(p)
  }));
  let oddsFit: OddsFit | null = null;
  let oddsValidation: OddsValidation | null = null;
  try {
    const validation = validateOdds(oddsSamples, 5);
    if (Number.isFinite(validation.auc) && validation.auc > validation.auc_base_rate + 0.02) {
      oddsFit = fitOdds(oddsSamples, 1);
      oddsValidation = validation;
    }
  } catch {
    oddsFit = null;
  }
  const oddsFor = (p: SnapshotProtocol): number => {
    const age = ageInDays(p.listed_at, snapshot.as_of);
    if (oddsFit !== null) {
      const p2 = predictOdds(oddsFit, { category: p.category, tvl: p.tvl_usd, age_days: age, chains: p.chains.length });
      if (Number.isFinite(p2) && p2 > 0 && p2 < 1) return p2;
    }
    return odds.get(p.category ?? '(uncategorised)')?.odds ?? baseRate;
  };
  const watch = new Set(snapshot.watchlist);
  const pre = snapshot.protocols.filter(isPreToken);

  const rankable: SnapshotProtocol[] = [];
  const setAside: SetAsideRow[] = [];
  for (const p of pre) {
    const reason = watch.has(p.slug) ? null : setAsideReason(p);
    if (reason === null) rankable.push(p);
    else setAside.push({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, why: reason });
  }
  setAside.sort((a, b) => b.tvl_usd - a.tvl_usd);

  const scored = rankable.map((p) => {
    const { implied, implied_low, implied_high, parts: decomposition } = decompose(p, snapshot, marketMedian, sectors, curveFit, oddsFor);
    return {
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      mcap_usd: p.mcap_usd,
      listed_at: p.listed_at,
      age_days: decomposition.age_days,
      on_watchlist: watch.has(p.slug),
      below_floor: p.tvl_usd < snapshot.floor_usd,
      implied_value_usd: implied,
      implied_low_usd: implied_low,
      implied_high_usd: implied_high,
      launch_odds: decomposition.launch_odds,
      expected_value_usd: decomposition.expected_value_usd,
      pro_rata_usd: decomposition.pro_rata_usd,
      decomposition,
      driver: driverOf(p, decomposition, snapshot, snapshot.floor_usd),
      plan_gas_low_usd: planGas(p.chains)[0],
      plan_gas_high_usd: planGas(p.chains)[1],
      plan_gas_transactions: Math.min(p.chains.length, 3) * 2,
      plan_hold_days: decomposition.age_days !== null && decomposition.age_days > 730 ? 28 : 45,
      farm_steps: farmPlan(p, decomposition, snapshot)
    } satisfies Omit<BoardRow, 'rank'>;
  });

  scored.sort((a, b) => b.implied_value_usd - a.implied_value_usd || b.tvl_usd - a.tvl_usd || a.slug.localeCompare(b.slug));
  // The gate takes a board of 100 to 4,000 rows. A sealed snapshot of the whole protocol universe can hold more
  // pre-token protocols than that, so the board keeps its best rows and makes sure every watchlist slug survives
  // the cut, instead of handing in a board the gate refuses.
  const MAX_ROWS = 3_950;
  let kept = scored;
  if (scored.length > MAX_ROWS) {
    // Every watchlist row stays; the rest of the board is the best of the others, re-sorted as one list.
    const onWatch = new Set(snapshot.watchlist);
    const watchRows = scored.filter((row) => onWatch.has(row.slug));
    const others = scored.filter((row) => !onWatch.has(row.slug));
    kept = [...watchRows, ...others.slice(0, Math.max(0, MAX_ROWS - watchRows.length))];
    kept.sort((a, b) => b.implied_value_usd - a.implied_value_usd || b.tvl_usd - a.tvl_usd || a.slug.localeCompare(b.slug));
    if (kept.length > MAX_ROWS) kept = kept.slice(0, MAX_ROWS);
  }
  const ordered = kept.map((row, i) => ({ ...row, rank: i + 1 }));
  let bootstrap: Bootstrap | null = null;
  if (curveFit !== null) {
    try {
      bootstrap = bootstrapRanks(
        samples,
        ordered.map((row) => ({ slug: row.slug, tvl: row.tvl_usd, age_days: row.age_days, chains: row.chains.length, category: row.category, scale: row.decomposition.scale_multiplier })),
        curveFit.features,
        marketMedian,
        { delta: MODEL.huber_delta, iterations: MODEL.huber_iterations },
        MODEL.bootstrap_resamples,
        MODEL.bootstrap_seed
      );
    } catch {
      bootstrap = null;
    }
  }
  const rows: BoardRow[] = ordered.map((row) => {
    const band = bootstrap === null ? undefined : bootstrap.bands.get(row.slug);
    return { ...row, rank_p10: band ? band.p10 : row.rank, rank_p90: band ? band.p90 : row.rank };
  });

  const live: LiveRow[] = snapshot.protocols
    .filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd as number,
      ratio: Number(((p.mcap_usd as number) / p.tvl_usd).toFixed(4))
    }))
    .sort((a, b) => b.mcap_usd - a.mcap_usd);

  return {
    model_version: MODEL_VERSION,
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    counts: {
      protocols: snapshot.protocols.length,
      pre_token: pre.length,
      live: snapshot.protocols.length - pre.length,
      watchlist: snapshot.watchlist.length,
      board: rows.length,
      below_floor: rows.filter((r) => r.below_floor).length
    },
    model: MODEL,
    market_median: marketMedian,
    base_rate: baseRate,
    odds: [...odds.values()].sort((a, b) => b.live + b.pre - (a.live + a.pre)),
    odds_model: oddsValidation,
    curve: {
      features: curveFit === null ? 0 : curveFit.features,
      coefficients: curveFit === null ? [] : curveFit.beta,
      means: curveFit === null ? [] : curveFit.mean,
      delta: MODEL.huber_delta,
      iterations: MODEL.huber_iterations,
      samples: samples.length
    },
    validation,
    validation_alternatives: alternatives,
    checks,
    bootstrap: bootstrap === null
      ? { resamples: 0, seed: MODEL.bootstrap_seed, top10_stability: 0 }
      : { resamples: bootstrap.resamples, seed: bootstrap.seed, top10_stability: bootstrap.top10_stability },
    sectors: [...sectors.values()]
      .map((s) => ({ ...s, offset: curveFit === null ? 1 : Math.exp(curveFit.offsets.get(s.category) ?? 0) }))
      .sort((a, b) => b.samples - a.samples || a.category.localeCompare(b.category)),
    rows,
    live,
    set_aside: setAside,
    pre_token_keys: pre.map((p) => p.slug)
  };
}

/** Mirrors the gate's board rules so a bad board fails here, not at submission. */
export function boardIssue(rows: BoardRow[], snapshot: Snapshot): string | null {
  if (rows.length < 100 || rows.length > 4_000) return `the board holds ${rows.length} rows, and the gate takes 100 to 4000`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  const ranks = new Set<number>();
  let previous = Number.POSITIVE_INFINITY;
  for (const row of rows) {
    if (!known.has(row.slug)) return `${row.slug} is not a protocol in the snapshot`;
    if (seen.has(row.slug)) return `${row.slug} appears twice`;
    seen.add(row.slug);
    if (!Number.isInteger(row.rank) || row.rank < 1) return `${row.slug} has rank ${row.rank}`;
    if (ranks.has(row.rank)) return `rank ${row.rank} appears twice`;
    ranks.add(row.rank);
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd < 1) return `${row.slug} has implied value ${row.implied_value_usd}`;
    if (row.implied_value_usd > 100_000_000_000_000) return `${row.slug} implies more than the gate allows`;
    if (row.implied_value_usd > previous) return `${row.slug} breaks the descending order of implied value`;
    previous = row.implied_value_usd;
    if (!Array.isArray(row.farm_steps) || row.farm_steps.length < 3 || row.farm_steps.length > 12) return `${row.slug} has ${row.farm_steps?.length ?? 0} farm steps`;
    for (const step of row.farm_steps) {
      const trimmed = String(step).trim();
      if (trimmed.length < 20 || trimmed.length > 600) return `${row.slug} has a farm step of ${trimmed.length} characters`;
    }
  }
  if (rows.length > 1 && new Set(rows.map((r) => r.implied_value_usd)).size === 1) return 'every implied value is the same, so the board ranks nothing';
  for (const slug of snapshot.watchlist) if (!seen.has(slug)) return `${slug} is on the watchlist and missing from the board`;
  return null;
}

/** The page's data: one script that assigns window.RADAR, with the farm plans kept in the board file. */
export function dataScript(radar: Radar): string {
  const payload = {
    model_version: radar.model_version,
    as_of: radar.as_of,
    floor_usd: radar.floor_usd,
    counts: radar.counts,
    model: radar.model,
    market_median: radar.market_median,
    base_rate: radar.base_rate,
    odds: radar.odds,
    odds_model: radar.odds_model,
    curve: radar.curve,
    validation: radar.validation,
    validation_alternatives: radar.validation_alternatives,
    checks: radar.checks,
    bootstrap: radar.bootstrap,
    sectors: radar.sectors.map((s) => ({
      category: s.category,
      samples: s.samples,
      raw_median: s.raw_median,
      multiple: s.multiple,
      multiple_low: s.multiple_low,
      multiple_high: s.multiple_high,
      offset: s.offset,
      basis: s.basis,
      tvl_sum: s.tvl_sum,
      peers: s.members.slice(0, 6).map((m) => ({ slug: m.slug, name: m.name, tvl_usd: m.tvl_usd, mcap_usd: m.mcap_usd, ratio: Number(m.ratio.toFixed(3)) }))
    })),
    rows: radar.rows.map((r) => ({
      rank: r.rank,
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      listed_at: r.listed_at,
      age_days: r.age_days,
      on_watchlist: r.on_watchlist,
      below_floor: r.below_floor,
      implied_value_usd: r.implied_value_usd,
      implied_low_usd: r.implied_low_usd,
      implied_high_usd: r.implied_high_usd,
      rank_p10: r.rank_p10,
      rank_p90: r.rank_p90,
      launch_odds: r.launch_odds,
      expected_value_usd: r.expected_value_usd,
      pro_rata_usd: r.pro_rata_usd,
      driver: r.driver,
      plan_gas_low_usd: r.plan_gas_low_usd,
      plan_gas_high_usd: r.plan_gas_high_usd,
      plan_gas_transactions: r.plan_gas_transactions,
      plan_hold_days: r.plan_hold_days,
      d: r.decomposition,
      steps: r.farm_steps
    })),
    live: radar.live.slice(0, 120),
    set_aside: radar.set_aside.slice(0, 40).map((s) => ({ slug: s.slug, name: s.name, category: s.category, tvl_usd: s.tvl_usd, why: s.why })),
    set_aside_total: radar.set_aside.length
  };
  return `window.RADAR = ${JSON.stringify(payload)};\n`;
}
