// Stat-valuation tables used by the scoring function. All numbers are documented in README.md.
// unitValue: rough "souls per unit" of a stat, used to convert an item's raw stat lines into a
// soul-equivalent value so that value-per-soul can be compared across items.
export const UNIT_VALUE: Record<string, number> = {
  BaseAttackDamagePercent: 55, BonusFireRate: 60, BonusClipSizePercent: 20, BulletLifestealPercent: 45,
  BonusBulletSpeedPercent: 8, BulletArmorReduction: 45, NonPlayerBonusWeaponPower: 12,
  TechPower: 60, TechPowerPercent: 50, SpiritPower: 60, BonusSpirit: 60, AbilityLifestealPercentHero: 45,
  CooldownReduction: 70, TechRangeMultiplier: 40, TechRadiusMultiplier: 30, BonusAbilityDurationPercent: 50,
  MagicResistReduction: 45, TechPowerReduction: 30,
  BonusHealth: 6, BulletResist: 55, TechResist: 55, OutOfCombatHealthRegen: 30, BonusHealthRegen: 60,
  BonusMoveSpeed: 350, BonusSprintSpeed: 150, Stamina: 250, StatusResistancePercent: 25, SlowResistancePercent: 15,
  BonusMeleeDamagePercent: 12, MeleeResistPercent: 15, CombatBarrier: 4,
};

// Which stats each build archetype cares about (multiplier on the unit value).
export interface Archetype { key: string; name: string; tagline: string; slotBias: Record<'weapon' | 'vitality' | 'spirit', number>; statMult: Record<string, number> }

// One build per hero. Stat multipliers are neutral (1.0 for every stat): the hero fit comes from the
// kit profile term, the slot mix from what the population actually buys. No slot bias.
export const ARCHETYPES: Archetype[] = [
  {
    key: 'recommended', name: 'Recommended build', tagline: 'What high-rank players buy on this hero, in the order they buy it.',
    slotBias: { weapon: 1, vitality: 1, spirit: 1 },
    statMult: {},
  },
];

// Scoring weights and selection limits (see the wiki "How the Build Generator Works"). One mutable
// object so scripts/tune.ts can sweep them; the app never changes it at runtime. Current values were
// chosen by scripts/tune.ts to maximise mean panel agreement over all 38 heroes (2026-10-01, after the 12-slot cap and sell-later
// items landed), so they are in-sample for that panel.
export const PARAMS = {
  weights: { popularity: 3.0, winLift: 1.5, efficiency: 0.05, kit: 0, synergy: 0, active: -0.2, matchup: 0 },
  winShrinkFrac: 0.2,       // Bayesian shrinkage: prior weight = 20% of the hero's most-bought item's matches
  minUsage: 0.12,           // ignore items bought in <12% (relative) of games: their win rates are selection-biased noise
  maxItems: 12,             // the game has 12 item slots; a component that is upgraded later shares its upgrade's slot
  minItems: 12,             // must stay <= maxItems: the filler step does not track slots
  maxUpgradeSteps: 6,       // extra entries allowed for component -> upgrade pairs (they share a slot)
  slotCap: 7,               // items per slot type; a balance heuristic, not a game rule (any slot holds any type)
  maxActives: 5,
  // Items top players usually sell later to make room (cheap early items like Extra Regen). Such an item
  // does not count against maxItems: it is sold when a later purchase needs its slot.
  sellMinShare: 0.1,        // sold (not upgraded) by >=10% of the sampled top players who bought it
  sellMinBuyers: 20,        // ... out of at least this many buyers in the sample
  sellMinUsage: 0.25,       // a sell-later item joins the build when bought in >=25% (relative) of games ...
  sellMaxBuyTimeS: 1200,    // ... and bought on average before this game time
  maxSold: 5,               // at most this many sell-later items per build
  // Corrupted copies (Broker, from about minute 30): suggest swapping a kept T3/T4 item when games with the
  // corrupted copy were won more often than games with the normal copy (both 30+ min games, all ranks).
  corruptMinMatches: 100,   // corrupted games needed before we trust the gap
  corruptPrior: 300,        // shrink the corrupted win rate toward the normal one by this many pseudo-games
  corruptMinGain: 0.005,    // shrunk gain needed (0.5 points)

  phaseTimeS: { early: 600, mid: 1320 }, // <10 min early, <22 min mid, else late
  tierMin: { 1: 0, 2: 3 } as Record<number, number>, // minimum items of tier 1 / tier 2
  pairMinMatches: 200,      // item pairs with fewer matches carry no synergy signal
  // Build styles (detected at fetch time, scripts/styles.mjs): a style population is only used when its
  // most-bought item has this many matches; otherwise the hero falls back to one build.
  minStyleMatches: 500,
};
export const WEIGHTS = PARAMS.weights;
// Population choice: generate from the high-rank population (lobby average badge >= the snapshot's
// top_min_average_badge, currently 90 = Phantom+) when it has enough data, else fall back to all ranks.
export const MIN_TOP_ITEM_MATCHES = 500;    // the hero's most-bought item needs >=500 high-rank matches
export const MIN_TOP_SEQ_MATCHES = 200;     // the best high-rank ability sequence needs >=200 matches
// Under either threshold the hero uses all ranks since the patch with every high-rank game counted this many times
// (items and ability sequences decided separately), so high-rank play still leads while the sample stays big enough.
export const TOP_GAME_WEIGHT = 4;
// Matchup (enemy-counter) term, see plans/matchup-builds.md. Higher than Brawl's MIN_VS_MATCHES=50:
// this generator's matchup population is far bigger, so a stricter cutoff still leaves usable rows
// while cutting more noise.
export const MIN_VS_MATCHES = 300;
