// Deterministic build generator. Inputs: item catalog, hero + ability assets, and the AGGREGATE
// analytics snapshot for the hero (item-stats, ability-order-stats, item-permutation-stats).
// The one per-player input is a pinned player's games (analytics.pin, see ./pin.ts): the main build of his
// hero takes his items and ability order first.
import type { Ability, AbilityOrderStat, AbilityStep, AnalyticsPopulation, Build, BuildItem, BuildPopulation, Hero, HeroAnalytics, Item, ItemAbilityOrderStats, ItemStat, MatchupStats, PairStat, Phase, SlotType } from '../types';
import { ARCHETYPES, MIN_TOP_ITEM_MATCHES, MIN_TOP_SEQ_MATCHES, MIN_VS_MATCHES, PARAMS, TOP_GAME_WEIGHT, UNIT_VALUE, type Archetype } from './stats';
import { pinProfile } from './pin';
import { kitProfile } from './kit';
import { pickAbilityOrder } from './abilities';

export interface GeneratorInput {
  hero: Hero; abilities: Ability[]; items: Item[]; analytics: HeroAnalytics;
  /** Opt-in enemy-counter term (plans/matchup-builds.md). Absent, or PARAMS.weights.matchup === 0, is a strict no-op. */
  matchup?: { enemies: number[]; stats: MatchupStats };
}

const shrink = (wins: number, matches: number, K: number, mean: number) => (wins + K * mean) / (matches + K);

const num = (v: unknown) => { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/[^-\d.]/g, '')); return Number.isFinite(n) ? n : 0; };

/** An item that is put on one ability (Quicksilver Reload, Duration Extender...): its text says "imbue". */
export const isImbueItem = (i: Item) => (i.tooltip_sections ?? []).some((s) => (s.section_attributes ?? []).some((a) => /imbue/i.test(a.loc_string ?? '')));

/** Soul-equivalent value of an item's stat lines under a set of per-stat multipliers. */
export function statValue(item: Item, mult: Record<string, number>): number {
  let v = 0;
  for (const [k, p] of Object.entries(item.properties)) {
    const unit = UNIT_VALUE[k];
    if (!unit) continue;
    v += Math.abs(num(p.value)) * unit * (mult[k] ?? 1);
  }
  return v;
}

/** charge-item ability sequences and the population (high-rank or all ranks) they come from */
interface ChargeOrders { kind: 'top' | 'all' | 'weighted'; rows: ItemAbilityOrderStats }
interface Scored { item: Item; stat: ItemStat; pop: number; winLift: number; eff: number; kit: number; matchupLift: number; matchupEnemies: number[]; base: number }

// Weighted mix: all-ranks rows since the patch with each high-rank game counted TOP_GAME_WEIGHT times. The all-ranks
// rows already hold every high-rank game once, so the high-rank rows are added TOP_GAME_WEIGHT - 1 more times.
const EXTRA = TOP_GAME_WEIGHT - 1;
function blendItems(all: ItemStat[], top: ItemStat[]): ItemStat[] {
  const t = new Map(top.map((s) => [s.item_id, s]));
  return all.map((a) => {
    const h = t.get(a.item_id);
    if (!h || !h.matches) return a;
    const m = a.matches + EXTRA * h.matches;
    const avg = (k: 'avg_buy_time_s' | 'avg_sell_time_s' | 'avg_buy_time_relative' | 'avg_sell_time_relative') => ((a[k] ?? 0) * a.matches + EXTRA * (h[k] ?? 0) * h.matches) / m;
    return {
      ...a, wins: a.wins + EXTRA * h.wins, losses: a.losses + EXTRA * h.losses, matches: m, players: a.players + EXTRA * h.players,
      avg_buy_time_s: avg('avg_buy_time_s'), avg_sell_time_s: avg('avg_sell_time_s'), avg_buy_time_relative: avg('avg_buy_time_relative'), avg_sell_time_relative: avg('avg_sell_time_relative'),
    };
  });
}
// Rows are keyed lists (an ability sequence, an item pair). A high-rank row missing from the all-ranks list was cut
// from it by the fetch's row limit, so its games count TOP_GAME_WEIGHT times on their own.
function blendRows<T extends { wins: number; losses: number; matches: number }>(all: T[], top: T[], key: (r: T) => string, players: boolean): T[] {
  const add = (r: T, h: T, f: number): T => ({ ...r, wins: r.wins + f * h.wins, losses: r.losses + f * h.losses, matches: r.matches + f * h.matches, ...(players ? { players: (r as unknown as { players: number }).players + f * (h as unknown as { players: number }).players } : {}) });
  const t = new Map(top.map((r) => [key(r), r]));
  const out = all.map((a) => { const h = t.get(key(a)); t.delete(key(a)); return h ? add(a, h, EXTRA) : a; });
  for (const h of t.values()) out.push(add(h, h, EXTRA));
  return out.sort((x, y) => y.matches - x.matches || key(x).localeCompare(key(y)));
}
const blendSeqs = (all: AbilityOrderStat[], top: AbilityOrderStat[]) => blendRows(all, top, (r) => r.abilities.join(','), true);
const blendPairs = (all: PairStat[], top: PairStat[]) => blendRows(all, top, (r) => r.item_ids.join(','), false);

/**
 * Picks the aggregate population to generate from. The high-rank population is preferred because
 * the app's goal is a build that top players would recognise; it is only used when the sample is
 * big enough for win rates and buy times to be stable. Under the threshold the hero uses the weighted
 * mix (all ranks, each high-rank game counted TOP_GAME_WEIGHT times). Ability sequences are chosen
 * separately because they are much sparser than item stats.
 */
export function choosePopulation(analytics: HeroAnalytics): { items: AnalyticsPopulation; abilities: AnalyticsPopulation; chargeOrders: ChargeOrders[]; info: BuildPopulation } {
  const all: AnalyticsPopulation = analytics;
  const top = analytics.top;
  const topItemMatches = top ? Math.max(0, ...top.item_stats.map((s) => s.matches)) : 0;
  const topSeqMatches = top ? Math.max(0, ...top.ability_order_stats.map((s) => s.matches)) : 0;
  const useTop = !!top && topItemMatches >= MIN_TOP_ITEM_MATCHES;
  const useTopSeq = !!top && topSeqMatches >= MIN_TOP_SEQ_MATCHES;
  const mixItems = !!top && !useTop, mixSeq = !!top && !useTopSeq;
  const itemsPop: AnalyticsPopulation = useTop ? top! : mixItems
    ? { item_stats: blendItems(all.item_stats, top!.item_stats), ability_order_stats: all.ability_order_stats, permutation_stats: blendPairs(all.permutation_stats, top!.permutation_stats) }
    : all;
  const seqPop: AnalyticsPopulation = useTopSeq ? top! : mixSeq
    ? { item_stats: itemsPop.item_stats, ability_order_stats: blendSeqs(all.ability_order_stats, top!.ability_order_stats), permutation_stats: itemsPop.permutation_stats }
    : all;
  // charge-item sequences from the same population the ability order comes from
  const allCharge = analytics.item_ability_order_stats, topCharge = top?.item_ability_order_stats;
  let chargeOrders: ChargeOrders[] = [];
  if (useTopSeq) chargeOrders = topCharge ? [{ kind: 'top', rows: topCharge }] : [];
  else if (mixSeq && (allCharge || topCharge)) {
    const rows: ItemAbilityOrderStats = {};
    for (const id of new Set([...Object.keys(allCharge ?? {}), ...Object.keys(topCharge ?? {})])) rows[id] = blendSeqs(allCharge?.[id] ?? [], topCharge?.[id] ?? []);
    chargeOrders = [{ kind: 'weighted', rows }];
  } else if (allCharge) chargeOrders = [{ kind: 'all', rows: allCharge }];
  const allItemMatches = Math.max(0, ...all.item_stats.map((s) => s.matches));
  return {
    items: itemsPop,
    abilities: seqPop,
    chargeOrders,
    info: {
      kind: useTop ? 'top' : mixItems ? 'weighted' : 'all', minBadge: useTop || mixItems ? top!.min_average_badge : null,
      // real games behind the build (a weighted mix reports the all-ranks games, not the weighted count)
      matches: useTop ? topItemMatches : allItemMatches,
      abilitySequenceKind: useTopSeq ? 'top' : mixSeq ? 'weighted' : 'all',
      ...(mixItems || mixSeq ? { topWeight: TOP_GAME_WEIGHT } : {}),
    },
  };
}

export type Population = ReturnType<typeof choosePopulation>;

const SLOT_NAME: Record<SlotType, string> = { weapon: 'Weapon build', vitality: 'Vitality build', spirit: 'Spirit build' };

/**
 * One population per established build style, or an empty list when the hero has a single style.
 * Styles are detected at fetch time from conditional aggregate stats (scripts/styles.mjs): the main
 * style is the high-rank population minus the games built around any alternative style's anchors, and
 * each alternative style is the population of games where its seed item was bought. Every style must
 * have enough games behind it, else the hero falls back to one build from the whole population.
 */
export function stylePopulations(input: GeneratorInput): Population[] {
  const styles = input.analytics.top?.styles ?? [];
  const base = choosePopulation(input.analytics);
  if (styles.length < 2 || base.info.kind !== 'top') return [];
  if (styles.some((s) => s.matches < PARAMS.minStyleMatches)) return [];
  const catalog = new Map(input.items.map((i) => [i.id, i]));
  const usage = styles.map((s) => { const n = Math.max(1, ...s.item_stats.map((x) => x.matches)); return new Map(s.item_stats.map((x) => [x.item_id, x.matches / n])); });
  const named = styles.map((s, k) => {
    // defining items: bought in >=40% of this style's games and clearly more than in any other style
    const defining = [...usage[k]]
      .filter(([id, u]) => catalog.has(id) && u >= 0.4)
      .map(([id, u]) => ({ item: catalog.get(id)!, edge: u - Math.max(0, ...usage.filter((_, j) => j !== k).map((o) => o.get(id) ?? 0)) }))
      .filter((d) => d.edge > 0.15)
      .sort((a, b) => b.edge - a.edge || a.item.id - b.item.id).slice(0, 5);
    const bySlot: Record<SlotType, number> = { weapon: 0, vitality: 0, spirit: 0 };
    for (const d of defining) bySlot[d.item.item_slot_type] += d.edge;
    const slot = (Object.keys(bySlot) as SlotType[]).sort((a, b) => bySlot[b] - bySlot[a])[0];
    return { s, defining: defining.map((d) => d.item), name: defining.length ? SLOT_NAME[slot] : null };
  });
  const dup = (n: string | null) => n === null || named.filter((x) => x.name === n).length > 1;
  return named.map(({ s, defining, name }): Population => {
    const seed = s.seed === null ? null : catalog.get(s.seed) ?? null;
    const anchors = s.anchors.map((id) => catalog.get(id)).filter((i): i is Item => !!i);
    const exclude = s.exclude.map((id) => catalog.get(id)).filter((i): i is Item => !!i);
    const seqMatches = Math.max(0, ...s.ability_order_stats.map((x) => x.matches));
    const abilities = seqMatches >= MIN_TOP_SEQ_MATCHES ? s : base.abilities;
    const finalName = dup(name) ? (seed ? `${seed.name} build` : 'Standard build') : name!;
    const tagline = seed
      ? `Games built around ${seed.name} (${(s.share * 100).toFixed(0)}% of high-rank games). Defining items: ${defining.map((i) => i.name).join(', ') || anchors.map((i) => i.name).join(', ')}.`
      : `The common build (${(s.share * 100).toFixed(0)}% of high-rank games), leaving out games built around ${exclude.map((i) => i.name).join(', ')}.`;
    return {
      items: { item_stats: s.item_stats, ability_order_stats: s.ability_order_stats, permutation_stats: base.items.permutation_stats },
      abilities: { item_stats: abilities.item_stats, ability_order_stats: abilities.ability_order_stats, permutation_stats: base.items.permutation_stats },
      // the style's own charge-item sequences first, then the whole high-rank population's
      chargeOrders: [...(s.item_ability_order_stats ? [{ kind: 'top' as const, rows: s.item_ability_order_stats }] : []), ...base.chargeOrders],
      info: { kind: 'top', minBadge: base.info.minBadge, matches: s.matches, abilitySequenceKind: seqMatches >= MIN_TOP_SEQ_MATCHES ? 'top' : base.info.abilitySequenceKind, style: { key: s.key, share: s.share, seed, anchors, exclude, defining, name: finalName, tagline } },
    };
  });
}

export function generateBuilds(input: GeneratorInput): Build[] {
  const styled = stylePopulations(input);
  if (styled.length >= 2) return styled.map((p) => generateBuild(input, ARCHETYPES[0], p));
  return ARCHETYPES.map((a) => generateBuild(input, a));
}

export function generateBuild(input: GeneratorInput, arch: Archetype, population?: Population): Build {
  const { hero, abilities, items } = input;
  const { weights: WEIGHTS, winShrinkFrac: WIN_SHRINK_FRAC, minUsage: MIN_USAGE, maxItems: MAX_ITEMS, minItems: MIN_ITEMS, maxUpgradeSteps: MAX_UPGRADE_STEPS, slotCap: SLOT_CAP, maxActives: MAX_ACTIVES, phaseTimeS: PHASE_TIME_S, tierMin: TIER_MIN, pairMinMatches, sellMinShare, sellMinBuyers, sellMinUsage, sellMaxBuyTimeS, maxSold: MAX_SOLD } = PARAMS;
  const pop = population ?? choosePopulation(input.analytics);
  const analytics = pop.items;
  const catalog = new Map(items.filter((i) => i.shopable && !i.disabled && i.cost > 0).map((i) => [i.id, i]));
  const kit = kitProfile(hero, abilities);
  const allStats = analytics.item_stats.filter((s) => catalog.has(s.item_id) && s.matches > 0);
  const maxMatches = Math.max(1, ...allStats.map((s) => s.matches));

  // Matchup (enemy-counter) term: opt-in, its own wider population (see plans/matchup-builds.md).
  // Only active when both an input is given AND the weight is non-zero, so passing `matchup` with
  // weight 0 is still a strict no-op (matches "output unchanged at weight 0" requirement).
  const matchup = input.matchup;
  const matchupActive = !!matchup && WEIGHTS.matchup !== 0;
  const wideStats = new Map<number, ItemStat | { item_id: number; wins: number; matches: number }>();
  const vsMean = new Map<number, number>();
  const KvsByEnemy = new Map<number, number>();
  let matchupMeanAll = 0.5, KAll = 0;
  if (matchupActive) {
    const wide = matchup!.stats;
    for (const s of wide.all) wideStats.set(s.item_id, s);
    const totalWAll = wide.all.reduce((a, s) => a + s.wins, 0), totalMAll = wide.all.reduce((a, s) => a + s.matches, 0);
    matchupMeanAll = totalMAll ? totalWAll / totalMAll : 0.5;
    const maxMatchesWide = Math.max(1, ...wide.all.map((s) => s.matches));
    KAll = Math.max(200, WIN_SHRINK_FRAC * maxMatchesWide);
    for (const e of matchup!.enemies) {
      const rows = wide.vs[String(e)];
      if (!rows) continue;
      const w = rows.reduce((a, r) => a + r.wins, 0), m = rows.reduce((a, r) => a + r.matches, 0);
      if (m) vsMean.set(e, w / m);
      // K for the per-enemy shrinkage must be scaled to the per-enemy vs-rows' own matches, not the
      // whole population's top item — those rows have far fewer matches (one enemy vs. every enemy
      // combined), so reusing the whole-population K over-shrinks liftVs to ~0 and erases the signal
      // that liftAll is meant to be compared against.
      const maxMatchesVs = Math.max(1, ...rows.map((r) => r.matches));
      KvsByEnemy.set(e, Math.max(200, WIN_SHRINK_FRAC * maxMatchesVs));
    }
  }
  // Pick-rate divergence: how much more (or less) often this item is bought against a given enemy
  // than overall, as a two-proportion z-score. This is the signal, not win-rate lift — see
  // docs/matchup-experiment.md "Pick-rate divergence" for why: at available sample sizes the
  // win-rate delta between an item's performance vs. one enemy and its baseline is the same size as,
  // or smaller than, sampling noise (largest observed lift ~0.045 against ~0.06 noise floor), while
  // whether an item was bought is known exactly for every match, so the same sample gives an order of
  // magnitude more statistical power. The win-rate delta is kept only as a veto: an item that is
  // picked disproportionately against an enemy but demonstrably loses more when it is, is dropped.
  const totalMatchesAll = [...wideStats.values()].reduce((a, s) => a + s.matches, 0);
  const totalMatchesVsEnemy = new Map<number, number>();
  if (matchupActive) {
    for (const e of matchup!.enemies) {
      const rows = matchup!.stats.vs[String(e)];
      if (rows) totalMatchesVsEnemy.set(e, rows.reduce((a, r) => a + r.matches, 0));
    }
  }
  // Loosened past the ~0.06 noise floor documented above: a veto at -0.02 was catching normal
  // shrinkage noise on thin-sample items (e.g. it dropped Divine Barrier vs Pocket, a 59-sigma
  // pick-rate spike, over a -0.031 win-rate delta that's smaller than the noise floor itself). Only
  // a delta clearly past that floor should override a strong pick-rate signal.
  const WIN_RATE_VETO = -0.08; // an item that clearly loses more against an enemy is dropped regardless of pick rate
  const matchupLiftFor = (itemId: number): { lift: number; enemies: number[] } => {
    if (!matchupActive) return { lift: 0, enemies: [] };
    const wideStat = wideStats.get(itemId);
    if (!wideStat || !totalMatchesAll) return { lift: 0, enemies: [] };
    const pa = wideStat.matches / totalMatchesAll;
    const liftAll = shrink(wideStat.wins, wideStat.matches, KAll, matchupMeanAll) - matchupMeanAll;
    let sum = 0, n = 0; const hit: number[] = [];
    for (const e of matchup!.enemies) {
      const rows = matchup!.stats.vs[String(e)];
      const mean = vsMean.get(e);
      const Kvs = KvsByEnemy.get(e);
      const totalVsE = totalMatchesVsEnemy.get(e);
      if (!rows || mean === undefined || Kvs === undefined || !totalVsE) continue;
      const r = rows.find((x) => x.item_id === itemId);
      if (!r || r.matches < MIN_VS_MATCHES) continue;
      const liftVs = shrink(r.wins, r.matches, Kvs, mean) - mean;
      if (liftVs - liftAll < WIN_RATE_VETO) continue; // picked more but performs clearly worse: not a real counter
      const pv = r.matches / totalVsE;
      const se = Math.sqrt((pa * (1 - pa)) / totalVsE);
      const z = se > 0 ? (pv - pa) / se : 0;
      sum += Math.max(-1, Math.min(1, z / 30)); // squash to roughly the old lift term's scale
      n++; hit.push(e);
    }
    return { lift: n ? sum / n : 0, enemies: hit };
  };

  const stats = allStats.filter((s) => {
    if (s.matches / maxMatches >= MIN_USAGE) return true;
    // Let a counter item back into the candidate set even below the usage floor, as long as it has
    // usable matchup data and a positive lift (Healbane, Metal Skin etc. are often low-usage overall).
    return matchupActive && matchupLiftFor(s.item_id).lift > 0;
  });
  const K = Math.max(200, WIN_SHRINK_FRAC * maxMatches);
  const totalW = stats.reduce((a, s) => a + s.wins, 0), totalM = stats.reduce((a, s) => a + s.matches, 0);
  const meanWR = totalM ? totalW / totalM : 0.5;

  // 1) per-item base score
  const rawEff: number[] = [], rawKit: number[] = [];
  const pre = stats.map((s) => {
    const item = catalog.get(s.item_id)!;
    const eff = statValue(item, arch.statMult) / item.cost;
    const k = statValue(item, kit) / item.cost;
    rawEff.push(eff); rawKit.push(k);
    return { item, stat: s, eff, kit: k };
  });
  // Items whose value is an effect the stat table does not price (e.g. Mystic Burst, Healbane) have
  // statValue 0. That is "unknown", not "worthless": give them the median value of priced items so the
  // stat terms neither reward nor penalise them and popularity / win rate decide.
  const median = (xs: number[]) => { const s = xs.filter((x) => x > 0).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };
  const effMed = median(rawEff), kitMed = median(rawKit);
  for (const p of pre) { if (p.eff === 0) p.eff = effMed; if (p.kit === 0) p.kit = kitMed; }
  const effMax = Math.max(1e-9, ...pre.map((p) => p.eff)), kitMax = Math.max(1e-9, ...pre.map((p) => p.kit));
  const scored: Scored[] = pre.map(({ item, stat, eff, kit: k }) => {
    const pop = stat.matches / maxMatches;
    const shrunk = (stat.wins + K * meanWR) / (stat.matches + K);
    // Sample-size shrinkage does not remove selection bias: a late luxury item bought in 5% of games is
    // bought in games that are already being won, and that bias does not shrink with more matches.
    // The win rate is only an unbiased estimate of the item's effect when nearly everyone buys it, so
    // the lift is credited in proportion to usage (100% usage: full lift; 5% usage: 5% of it).
    const winLift = (shrunk - meanWR) * 10 * pop;
    const { lift: matchupLift, enemies: matchupEnemies } = matchupLiftFor(item.id);
    const base =
      WEIGHTS.popularity * Math.sqrt(pop) + WEIGHTS.winLift * winLift +
      WEIGHTS.efficiency * (eff / effMax) + WEIGHTS.kit * (k / kitMax) +
      WEIGHTS.matchup * matchupLift +
      (item.is_active_item ? WEIGHTS.active : 0);
    return { item, stat, pop, winLift, eff: eff / effMax, kit: k / kitMax, matchupLift, matchupEnemies, base: base * arch.slotBias[item.item_slot_type] };
  });

  // 2) pair synergy lookup
  const pair = new Map<string, number>();
  for (const p of analytics.permutation_stats) {
    if (p.item_ids.length !== 2 || p.matches < pairMinMatches) continue;
    const lift = (p.wins / p.matches - meanWR) * 10;
    const [a, b] = p.item_ids;
    pair.set(`${a}:${b}`, lift); pair.set(`${b}:${a}`, lift);
  }

  // Sell-later items: ones the hero's top players usually sell to make room rather than keep or upgrade.
  // Sell stats are hero-wide (shared by every style).
  const sellRate = new Map<number, number>();
  for (const r of input.analytics.top?.sell_stats?.items ?? [])
    if (r.buyers >= sellMinBuyers && r.sold / r.buyers >= sellMinShare) sellRate.set(r.item_id, r.sold / r.buyers);

  // 3) greedy selection under slot / tier / active caps.
  // Upgrade chains: an item and the item it upgrades into may BOTH be in the build (buy the
  // component early, upgrade later, as the in-game shop does). The upgrade takes over the
  // component's slot and only its incremental cost is paid. Slot and item caps count "final"
  // items only: a component that is later upgraded does not use a slot of its own.
  const chosen: { s: Scored; score: number; reasons: string[] }[] = [];
  const slotCount: Record<SlotType, number> = { weapon: 0, vitality: 0, spirit: 0 };
  const tierCount: Record<number, number> = {};
  let actives = 0, finals = 0;
  // sell-later items in the build (by class): bought early, sold when a later item needs the slot, so they
  // do not count as finals. One that later gets upgraded becomes a normal component instead.
  const sold = new Set<string>();
  const has = (id: number) => chosen.some((c) => c.s.item.id === id);
  // component class -> the chosen upgrade that consumes it (a component can only be upgraded once)
  const consumed = new Map<string, string>();
  const chosenClasses = () => new Set(chosen.map((c) => c.s.item.class_name));
  // returns the [component, upgrade] pair this item would form with an already chosen item, if any
  const chainPair = (it: Item): [string, string] | null => {
    const have = chosenClasses();
    const upgradeOfIt = chosen.find((c) => c.s.item.component_items.includes(it.class_name) && !consumed.has(it.class_name) && ![...consumed.values()].includes(c.s.item.class_name));
    if (upgradeOfIt) return [it.class_name, upgradeOfIt.s.item.class_name];
    const comp = it.component_items.find((c) => have.has(c) && !consumed.has(c));
    return comp ? [comp, it.class_name] : null;
  };

  // Pinned player first (main build only): every item he buys in two thirds of his games since the patch goes in,
  // at his average buy time, whatever the caps say. The greedy loop below then fills what is left from the stats.
  const pinOk = !pop.info.style || pop.info.style.key === 'main';
  const sigIds = new Set(abilities.filter((a) => hero.abilities.includes(a.class_name)).map((a) => a.id));
  const pin = pinOk ? pinProfile(input.analytics.pin, catalog, sigIds) : null;
  const pinTime = new Map<number, number>();
  const timeOf = (s: Scored) => pinTime.get(s.item.id) ?? s.stat.avg_buy_time_s;
  if (pin?.applied) for (const p of pin.items) {
    let s = scored.find((x) => x.item.id === p.item.id);
    if (!s) {
      // he buys it, the population rarely does: no score, his games are the reason
      const stat = analytics.item_stats.find((x) => x.item_id === p.item.id) ?? { item_id: p.item.id, wins: 0, losses: 0, matches: 0, players: 0, avg_buy_time_s: p.avgBuyTimeS, avg_sell_time_s: 0, avg_buy_time_relative: 0, avg_sell_time_relative: 0 };
      s = { item: p.item, stat, pop: stat.matches / maxMatches, winLift: 0, eff: 0, kit: 0, matchupLift: 0, matchupEnemies: [], base: 0 };
      scored.push(s);
    }
    const chain = chainPair(p.item);
    chosen.push({ s, score: s.base, reasons: [`${pin.player} buys it in ${p.games} of his ${pin.games} games since the patch`] });
    pinTime.set(p.item.id, p.avgBuyTimeS);
    if (chain) { consumed.set(chain[0], chain[1]); if (sold.delete(chain[0])) { slotCount[p.item.item_slot_type]++; finals++; } }
    else if (p.sold) sold.add(p.item.class_name);
    else { slotCount[p.item.item_slot_type]++; finals++; }
    tierCount[p.item.item_tier] = (tierCount[p.item.item_tier] ?? 0) + 1;
    if (p.item.is_active_item) actives++;
  }

  const tierShortfall = () => Object.entries(TIER_MIN).filter(([t, min]) => (tierCount[+t] ?? 0) < min).map(([t]) => +t);

  while (finals < MAX_ITEMS && chosen.length < MAX_ITEMS + MAX_UPGRADE_STEPS + MAX_SOLD) {
    const need = tierShortfall();
    const forcedTier = finals >= MAX_ITEMS - need.length * 2 ? need : []; // fill cheap tiers before we run out of room
    let best: { s: Scored; score: number; reasons: string[]; inChain: boolean; chain: [string, string] | null; sell: boolean } | null = null;
    for (const s of scored) {
      const it = s.item;
      if (has(it.id)) continue;
      // part of an upgrade chain already in the build: shares that slot instead of taking a new one
      const chain = chainPair(it);
      const inChain = !!chain;
      const sell = !inChain && sellRate.has(it.id) && sold.size < MAX_SOLD;
      if (!inChain && !sell && slotCount[it.item_slot_type] >= SLOT_CAP) continue;
      if (it.is_active_item && actives >= MAX_ACTIVES) continue;
      if (forcedTier.length && !forcedTier.includes(it.item_tier)) continue;
      let syn = 0, n = 0;
      for (const c of chosen) { const l = pair.get(`${it.id}:${c.s.item.id}`); if (l !== undefined) { syn += l; n++; } }
      syn = n ? syn / n : 0;
      const score = s.base + WEIGHTS.synergy * syn;
      if (!best || score > best.score || (score === best.score && it.id < best.s.item.id)) {
        const reasons: string[] = [];
        if (s.pop > 0.5) reasons.push(`bought in ${(s.stat.matches / maxMatches * 100).toFixed(0)}% of ${hero.name} games (relative)`);
        if (s.winLift > 0.1) reasons.push(`+${(s.winLift * 10).toFixed(1)}% win rate vs hero average`);
        if (s.eff > 0.6) reasons.push('high stat value per soul for this archetype');
        if (s.kit > 0.6) reasons.push(`scales ${hero.name}'s kit`);
        if (syn > 0.2) reasons.push('wins more alongside items already in the build');
        if (matchupActive && s.matchupLift > 0.1) reasons.push(`commonly picked against enemy hero ${s.matchupEnemies.join(', ')}`);
        best = { s, score, reasons, inChain, chain, sell };
      }
    }
    if (!best) break;
    chosen.push(best);
    const it = best.s.item;
    if (best.chain) {
      consumed.set(best.chain[0], best.chain[1]);
      // upgrading a sell-later item: the upgrade keeps that slot for good, so it now counts as a final
      // (a sell-later item is never itself picked as a component of a chosen upgrade, so `it` is the upgrade)
      if (sold.delete(best.chain[0])) { slotCount[it.item_slot_type]++; finals++; }
    } else if (best.sell) sold.add(it.class_name);
    else { slotCount[it.item_slot_type]++; finals++; }
    tierCount[it.item_tier] = (tierCount[it.item_tier] ?? 0) + 1;
    if (it.is_active_item) actives++;
  }
  // Sell-later items take no lasting slot, so they are not judged against the permanent items above: any
  // the population buys early in enough games joins the build (best score first, up to the cap).
  for (const s of [...scored].sort((a, b) => b.base - a.base || a.item.id - b.item.id)) {
    if (sold.size >= MAX_SOLD) break;
    const it = s.item;
    if (has(it.id) || !sellRate.has(it.id) || s.pop < sellMinUsage || timeOf(s) >= sellMaxBuyTimeS || chainPair(it)) continue;
    if (it.is_active_item && actives >= MAX_ACTIVES) continue;
    chosen.push({ s, score: s.base, reasons: [`bought early in ${(s.pop * 100).toFixed(0)}% of ${hero.name} games (relative)`] });
    sold.add(it.class_name);
    tierCount[it.item_tier] = (tierCount[it.item_tier] ?? 0) + 1;
    if (it.is_active_item) actives++;
  }
  if (chosen.length < MIN_ITEMS) {
    // relax slot caps: take best remaining by score
    for (const s of scored.sort((a, b) => b.base - a.base || a.item.id - b.item.id)) {
      if (chosen.length >= MIN_ITEMS) break;
      if (!has(s.item.id)) chosen.push({ s, score: s.base, reasons: ['filler: best remaining score'] });
    }
  }

  // 4) buy order = the hero's average purchase time from the aggregate stats, tie-break cost then id.
  // A component is always listed before the item that upgrades from it.
  chosen.sort((a, b) => timeOf(a.s) - timeOf(b.s) || a.s.item.cost - b.s.item.cost || a.s.item.id - b.s.item.id);
  for (let i = 0; i < chosen.length; i++) {
    const compClass = [...consumed].find(([, up]) => up === chosen[i].s.item.class_name)?.[0];
    const j = compClass ? chosen.findIndex((c, k) => k > i && c.s.item.class_name === compClass) : -1;
    if (j > i) { const [comp] = chosen.splice(j, 1); chosen.splice(i, 0, comp); }
  }
  let running = 0;
  const byClass = new Map(chosen.map((c) => [c.s.item.class_name, c.s.item]));
  let buildItems: BuildItem[] = chosen.map((c, i) => {
    const compClass = [...consumed].find(([, up]) => up === c.s.item.class_name)?.[0];
    const upgradesFrom = compClass ? byClass.get(compClass) : undefined;
    const paidCost = c.s.item.cost - (upgradesFrom?.cost ?? 0);
    running += paidCost;
    const t = timeOf(c.s);
    const phase: Phase = t < PHASE_TIME_S.early ? 'early' : t < PHASE_TIME_S.mid ? 'mid' : 'late';
    const reasons = upgradesFrom ? [`upgrades ${upgradesFrom.name} already in the build; pays only the ${paidCost} soul difference`, ...c.reasons] : c.reasons;
    return { item: c.s.item, phase, order: i + 1, runningTotal: running, paidCost, upgradesFrom, score: c.score, reasons, usageRate: c.s.pop, winRate: c.s.stat.matches ? c.s.stat.wins / c.s.stat.matches : 0, avgBuyTimeS: t };
  });
  // Sell points: walk the buy order holding items; when a purchase would go past the game's slot count,
  // sell the earliest-bought sell-later item still held to make room for it. One never needed is kept.
  // A purchase that finds every slot full and nothing left to sell is dropped, with any upgrade bought from it.
  const held: BuildItem[] = [];
  const dropped = new Set<BuildItem>();
  for (const b of buildItems) {
    if (b.upgradesFrom && buildItems.some((x) => dropped.has(x) && x.item.id === b.upgradesFrom!.id)) { dropped.add(b); continue; }
    if (b.upgradesFrom) { const k = held.findIndex((h) => h.item.id === b.upgradesFrom!.id); if (k >= 0) held.splice(k, 1); }
    if (!b.upgradesFrom && held.length >= MAX_ITEMS) {
      let k = held.findIndex((h) => sold.has(h.item.class_name));
      // a pinned player's item is never dropped: with nothing marked to sell, the earliest item that is not his goes
      if (k < 0 && pinTime.has(b.item.id)) k = Math.max(0, held.findIndex((h) => !pinTime.has(h.item.id)));
      if (k < 0) { dropped.add(b); continue; }
      const [out] = held.splice(k, 1); out.sellFor = b.item; out.sellRate = sellRate.get(out.item.id); out.reasons = [`some top players sell it later to make room; sell it when you buy ${b.item.name}`, ...out.reasons];
    }
    held.push(b);
  }
  if (dropped.size) {
    running = 0;
    buildItems = buildItems.filter((b) => !dropped.has(b));
    buildItems.forEach((b, i) => { b.order = i + 1; running += b.paidCost; b.runningTotal = running; });
  }
  // Corrupted copies: among items kept to the end, T3/T4 ones whose corrupted copy won more often than the
  // normal copy (shrunk toward the normal rate), ordered by that gain. Sold items are never swapped.
  const corrupted = new Map((input.analytics.corrupted?.items ?? []).map((r) => [r.item_id, r]));
  const corruptable = held.flatMap((b) => {
    const r = corrupted.get(b.item.id);
    if (!r || b.item.item_tier < 3 || r.corrupted.matches < PARAMS.corruptMinMatches || !r.normal.matches) return [];
    const nwr = r.normal.wins / r.normal.matches;
    const cwr = (r.corrupted.wins + PARAMS.corruptPrior * nwr) / (r.corrupted.matches + PARAMS.corruptPrior);
    return cwr - nwr >= PARAMS.corruptMinGain ? [{ b, gain: cwr - nwr, r, nwr }] : [];
  }).sort((x, y) => y.gain - x.gain);
  corruptable.forEach(({ b, gain, r, nwr }, i) => {
    b.corrupt = { rank: i + 1, gain, matches: r.corrupted.matches, normalWinRate: nwr, corruptedWinRate: r.corrupted.wins / r.corrupted.matches };
    b.reasons = [...b.reasons, `swap it for the corrupted copy at the Broker (${i === 0 ? 'first' : `#${i + 1}`}): games with the corrupted copy were won more often`];
  });
  // guarantee every phase has at least one item (fallback: split by thirds)
  const phases = new Set(buildItems.map((b) => b.phase));
  if (phases.size < 3) buildItems.forEach((b, i) => { b.phase = i < buildItems.length / 3 ? 'early' : i < (2 * buildItems.length) / 3 ? 'mid' : 'late'; });

  // A build with a charge item (Extra Charge, Rapid Recharge...) takes its ability order from the games where
  // that item was bought: those players level the abilities the charges go on much earlier. The first charge
  // item in buy order with enough sequence data decides; otherwise the population's order stands.
  const seqMax = (rows: { matches: number }[] | undefined) => Math.max(0, ...(rows ?? []).map((r) => r.matches));
  const charged = buildItems
    .filter((b) => !b.item.is_active_item && num(b.item.properties.BonusAbilityCharges?.value) > 0)
    .flatMap((b) => pop.chargeOrders.map((m) => ({ item: b.item, kind: m.kind, rows: m.rows[String(b.item.id)] })))
    .find((c) => seqMax(c.rows) >= MIN_TOP_SEQ_MATCHES);
  let ab = pickAbilityOrder(hero, abilities, charged ? charged.rows! : pop.abilities.ability_order_stats);
  // Pinned player's ability order: his most-used order point for point; any point his games never reach
  // (short games) follows in the order the stats give.
  const pinOrder = !!pin?.applied && pin.order.length > 0;
  if (pinOrder) {
    const seq = [...pin!.order];
    const mine = new Map<number, number>();
    for (const id of seq) mine.set(id, (mine.get(id) ?? 0) + 1);
    const n = new Map<number, number>();
    for (const st of ab.steps) { const k = (n.get(st.ability.id) ?? 0) + 1; n.set(st.ability.id, k); if (k > (mine.get(st.ability.id) ?? 0)) seq.push(st.ability.id); }
    const byId = new Map(abilities.map((a) => [a.id, a]));
    const seen = new Map<number, number>();
    const steps: AbilityStep[] = [];
    seq.forEach((id, index) => {
      const a = byId.get(id); const k = seen.get(id) ?? 0;
      if (!a || k > 3) return;
      seen.set(id, k + 1);
      steps.push({ ability: a, kind: k === 0 ? 'unlock' : k === 1 ? 'tier1' : k === 2 ? 'tier2' : 'tier3', index });
    });
    ab = { steps, support: { matches: pin!.games, winRate: pin!.wins / pin!.games } };
  }
  // Imbue items go on one ability. Published builds say which (fetchImbueTargets): the ability most of them pick for
  // this item, else the one they pick most for any imbue item, else the first non-ultimate ability the order maxes.
  const imbueRows = input.analytics.imbue_targets?.items ?? [];
  const inKit = (id: number) => ab.steps.some((s) => s.ability.id === id);
  const anyImbue = new Map<number, number>();
  for (const r of imbueRows) for (const t of r.targets) if (inKit(t.ability_id)) anyImbue.set(t.ability_id, (anyImbue.get(t.ability_id) ?? 0) + t.builds);
  const heroPick = [...anyImbue].sort((x, y) => y[1] - x[1])[0]?.[0];
  const maxed = ab.steps.find((s) => s.kind === 'tier3' && s.ability.ability_type !== 'ultimate') ?? ab.steps.find((s) => s.ability.ability_type !== 'ultimate');
  for (const b of buildItems) {
    if (!isImbueItem(b.item)) continue;
    const top = imbueRows.find((r) => r.item_id === b.item.id)?.targets.find((t) => inKit(t.ability_id));
    const id = top?.ability_id ?? heroPick ?? maxed?.ability.id;
    const ability = ab.steps.find((s) => s.ability.id === id)?.ability;
    if (ability) b.imbueOn = { ability, builds: top?.builds ?? 0 };
  }
  let info: BuildPopulation = charged && !pinOrder ? { ...pop.info, abilitySequenceKind: charged.kind, abilitySequenceItem: charged.item } : pop.info;
  if (pin) info = { ...info, pin: { player: pin.player, games: pin.games, applied: pin.applied, items: pin.items.length, orderGames: pin.orderGames } };
  const style = pop.info.style;
  return {
    key: style ? style.key : arch.key, name: style ? style.name : arch.name, tagline: style ? style.tagline : arch.tagline, heroId: hero.id,
    items: buildItems, totalCost: running,
    abilityOrder: ab.steps, abilityOrderSupport: ab.support,
    population: info,
  };
}
