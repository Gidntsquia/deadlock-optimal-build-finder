// Verifies the acceptance criteria that can be checked without a browser.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { choosePopulation, generateBuilds } from '../src/generator';
import { MIN_TOP_SEQ_MATCHES, TOP_GAME_WEIGHT } from '../src/generator/stats';
import { pinAbilityOrder, pinProfile } from '../src/generator/pin';
// @ts-expect-error plain .mjs module shared with fetch-data
import { PATCH_NAME, PATCH_SINCE } from './patch.mjs';
import { computeCoreSet, consensusAgreement, panelAgreementAcrossBuilds, validateAgainstPanel } from '../src/validation/heldout';
import { toGameBuildJson } from '../src/export/game-json';
import { SHOW_CORRUPTION } from '../src/features';

const read = (p: string) => JSON.parse(readFileSync(`public/data/${p}`, 'utf8'));
let fails = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) fails++;
};

const items = read('items.json'),
  heroes = read('heroes.json'),
  abilities = read('abilities.json'),
  manifest = read('manifest.json');
check(
  'item catalog has >=200 items',
  items.length >= 200,
  `${items.length} items, ${items.filter((i: any) => i.shopable && !i.disabled).length} currently shopable`,
);
check(
  'analytics snapshot for every active hero',
  heroes.every((h: any) => existsSync(`public/data/analytics/${h.id}.json`)),
  `${heroes.length} heroes`,
);
const vsets: any[] = manifest.validation_sets ?? [];
// a hero refetched from a patch on (analytics min_unix_timestamp) has had only days to collect games: >=5 each
const minSetMatches = (h: any) => (read(`analytics/${h.id}.json`).min_unix_timestamp ? 5 : 10);
// a hero first seen in top-rank games under 7 days before the fetch has no players with enough games yet
const tooNew = new Set(
  (manifest.new_heroes ?? []).filter((n: any) => Date.parse(manifest.fetched_at) / 1000 - n.first_game < 7 * 86400).map((n: any) => n.hero_id),
);
const short = heroes
  .filter((h: any) => !tooNew.has(h.id) && vsets.filter((v) => v.hero_id === h.id && v.matches >= minSetMatches(h)).length < 3)
  .map((h: any) => `${h.name} (${vsets.filter((v) => v.hero_id === h.id).length})`);
const newNames = heroes.filter((h: any) => tooNew.has(h.id)).map((h: any) => h.name);
check(
  'every active hero has >=3 validation sets with >=10 matches (>=5 since a patch), except one released under 7 days ago',
  short.length === 0,
  (short.length ? `short: ${short.join(', ')}` : `${vsets.length} sets over ${heroes.length} heroes`) +
    (newNames.length ? `; too new to validate: ${newNames.join(', ')}` : ''),
);
for (const v of vsets) {
  const z = read(v.file);
  // a pinned player is in the panel whatever his game count: the panel never reaches before the patch to fill it up
  const pinnedSet = read(`analytics/${v.hero_id}.json`).pin?.account_id === v.account_id;
  const need = pinnedSet ? 1 : 5;
  check(
    `${v.player} ${v.hero}: >=${need} matches${pinnedSet ? ' (pinned player, patch games only)' : ''}, all with purchases`,
    z.matches.length >= need && z.matches.every((m: any) => m.items.length > 0),
    `${z.matches.length} matches`,
  );
  check(
    `${v.player} ${v.hero}: matchmaking-only, hero matches`,
    z.hero_id === v.hero_id && z.account_id === v.account_id && z.matches.every((m: any) => [1, 2, 4].includes(m.match_mode) && m.game_mode === 1),
  );
}

// No pre-patch games: every data file records the window start it was fetched with (min_unix_timestamp), and each
// panel file its games' start times. Printed per hero (US Eastern time); any time before the patch fails.
{
  const et = (t: number) =>
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit' }).format(
      new Date(t * 1000),
    ) + ' ET';
  console.log(`data windows: the ${PATCH_NAME} patch went live ${et(PATCH_SINCE)} (unix ${PATCH_SINCE}); earliest game time each part can hold, per hero:`);
  const early: string[] = [];
  const need = (label: string, t: unknown) => {
    if (typeof t !== 'number' || !(t >= PATCH_SINCE)) early.push(`${label}: ${typeof t === 'number' ? `${t} (${et(t)})` : 'not recorded'}`);
    return typeof t === 'number' ? et(t) : 'not recorded';
  };
  for (const [file, d] of [
    ['manifest.json', manifest],
    ['hero-stats.json', read('hero-stats.json')],
    ['item-stats.json', read('item-stats.json')],
  ] as const) {
    need(file, d.min_unix_timestamp);
    if (d.patch !== PATCH_NAME) early.push(`${file}: patch "${d.patch}", want "${PATCH_NAME}"`);
  }
  for (const hero of heroes) {
    const a = read(`analytics/${hero.id}.json`);
    const parts = [
      `items ${need(`${hero.name} items`, a.min_unix_timestamp)}`,
      `ability order ${need(`${hero.name} ability order`, a.top?.min_unix_timestamp ?? a.min_unix_timestamp)}`,
      `styles ${need(`${hero.name} styles`, a.top?.styles_min_unix_timestamp)}`,
      `sell-later ${need(`${hero.name} sell stats`, a.top?.sell_stats?.min_unix_timestamp)}`,
      `charge orders ${need(`${hero.name} charge orders`, a.charge_orders_min_unix_timestamp)}`,
    ];
    if (a.patch !== PATCH_NAME) early.push(`${hero.name}: analytics patch "${a.patch}", want "${PATCH_NAME}"`);
    if (a.pin) {
      const starts = a.pin.matches.map((m: any) => m.start_time);
      parts.push(
        `${a.pin.player}'s games ${need(`${hero.name} pin window`, a.pin.min_unix_timestamp)}${starts.length ? `, oldest ${need(`${hero.name} pin oldest game`, Math.min(...starts))}` : ''}`,
      );
    }
    const sets = vsets.filter((v) => v.hero_id === hero.id);
    if (sets.length) {
      const files = sets.map((v) => read(v.file));
      for (const z of files) need(`${hero.name} panel window (${z.player})`, z.min_unix_timestamp);
      const starts = files.flatMap((z: any) => z.matches.map((m: any) => m.start_time));
      parts.push(`panel of ${sets.length}: oldest game ${need(`${hero.name} oldest panel game`, Math.min(...starts))} over ${starts.length} games`);
    } else parts.push('panel: none');
    console.log(`  ${hero.name}: ${parts.join('; ')}`);
  }
  check(
    `no game from before the ${PATCH_NAME} patch: every window start and every panel game is at or after ${PATCH_SINCE}`,
    early.length === 0,
    early.length ? early.join('; ') : `${heroes.length} heroes, manifest min_unix_timestamp ${manifest.min_unix_timestamp}`,
  );
  // rank mix: a hero short of high-rank games uses all ranks with each Phantom+ game counted TOP_GAME_WEIGHT times
  const mixed: string[] = [];
  for (const hero of heroes) {
    const b = generateBuilds({ hero, abilities, items, analytics: read(`analytics/${hero.id}.json`) })[0];
    const p = b.population;
    const which = [
      p.kind === 'weighted' ? `items (${p.matches.toLocaleString()} all-rank games)` : null,
      p.abilitySequenceKind === 'weighted' ? 'ability order' : null,
    ].filter(Boolean);
    if (which.length) mixed.push(`${hero.name}: ${which.join(' and ')}`);
  }
  console.log(
    `heroes on the weighted rank mix (all ranks since the patch, each Phantom+ game counted ${TOP_GAME_WEIGHT} times): ${mixed.join('; ') || 'none'}`,
  );
}

// generator must not reference any held-out player or snapshot (a pinned player's games reach it through the
// hero's analytics file, written by fetch-data: see src/generator/pin.ts)
const gen = readdirSync('src/generator')
  .map((f) => readFileSync(`src/generator/${f}`, 'utf8'))
  .join('\n');
const heldoutIds = [...new Set(vsets.map((v) => String(v.account_id)))];
check(
  'generator has no held-out player reference',
  !/validation\//i.test(gen) && !heldoutIds.some((id) => gen.includes(id)),
  `${heldoutIds.length} account ids checked`,
);
const readers = execSync("grep -rlE 'HeldoutPurchases>\\(|validation/[0-9]' src || true").toString().trim().split('\n').filter(Boolean);
check(
  'only validation module reads held-out snapshots',
  readers.every((f) => f.startsWith('src/validation/')),
  'files fetching the snapshot: ' + readers.join(', '),
);

// every hero generates a build, >=12 items each, <=12 held at once, 3 phases, running totals, 4 real abilities
const infAbilities = new Set(['Napalm', 'Flame Dash', 'Afterburn', 'Concussive Combustion']);
for (const hero of heroes) {
  const analytics = read(`analytics/${hero.id}.json`);
  let ok = true;
  const why: string[] = [];
  try {
    const builds = generateBuilds({ hero, abilities, items, analytics });
    if (builds.length < 1) {
      ok = false;
      why.push('no build');
    }
    for (const b of builds) {
      if (b.items.length < 12) {
        ok = false;
        why.push(`${b.name}: ${b.items.length} items`);
      }
      if (new Set(b.items.map((i) => i.phase)).size !== 3) {
        ok = false;
        why.push(`${b.name}: phases`);
      }
      // the game has 12 item slots; an upgrade replaces its component, so it takes no new slot; a sell-later
      // item frees its slot when the item it is sold for is bought
      let held = 0,
        peak = 0;
      for (const i of b.items) {
        held -= b.items.filter((x) => x.sellFor?.id === i.item.id).length;
        if (!i.upgradesFrom) held++;
        peak = Math.max(peak, held);
      }
      if (b.items.some((x) => x.sellFor && x.sellFor.id === x.item.id)) {
        ok = false;
        why.push(`${b.name}: item sold for itself`);
      }
      if (peak > 12) {
        ok = false;
        why.push(`${b.name}: holds ${peak} items, game allows 12`);
      }
      // corrupted-copy suggestions: only T3/T4 items kept to the end, ranked 1..n with no gaps
      const corrupt = b.items.filter((x) => x.corrupt);
      if (corrupt.some((x) => x.item.item_tier < 3 || x.sellFor || b.items.some((y) => y.upgradesFrom?.id === x.item.id))) {
        ok = false;
        why.push(`${b.name}: corrupt on a T1/T2, sold or upgraded item`);
      }
      if (
        corrupt
          .map((x) => x.corrupt!.rank)
          .sort((p, q) => p - q)
          .some((r, k) => r !== k + 1)
      ) {
        ok = false;
        why.push(`${b.name}: corrupt ranks not 1..n`);
      }
      let run = 0;
      for (const i of b.items) {
        run += i.paidCost;
        if (i.runningTotal !== run || !i.item.shop_image_webp) {
          ok = false;
          why.push(`${b.name}: totals/image`);
          break;
        }
      }
      const names = new Set(b.abilityOrder.map((s) => s.ability.name));
      if (names.size !== 4 || b.abilityOrder.filter((s) => s.kind === 'unlock').length !== 4) {
        ok = false;
        why.push(`${b.name}: abilities ${[...names]}`);
      }
      if (hero.id === 1 && ![...names].every((n) => infAbilities.has(n))) {
        ok = false;
        why.push('infernus names');
      }
    }
  } catch (e) {
    ok = false;
    why.push(String(e));
  }
  check(`hero ${hero.id} ${hero.name} generates`, ok, why.join('; '));
}

// a build with a passive charge item takes its ability order from the games where that item was bought:
// Infernus's charge buyers max Flame Dash (its charges come at T3) early, so the build must too. The generator only
// follows charge buyers' sequences once their best one has MIN_TOP_SEQ_MATCHES games (right after a patch it may not
// yet); below that the build must keep the population's order, and the check says how thin the data is.
{
  const inf = heroes.find((h: any) => h.id === 1);
  const infA = read('analytics/1.json');
  const builds = generateBuilds({ hero: inf, abilities, items, analytics: infA });
  const chargeItems = (b: any) => b.items.filter((i: any) => !i.item.is_active_item && parseFloat(i.item.properties.BonusAbilityCharges?.value ?? '0') > 0);
  const charge = (b: any) => chargeItems(b).length > 0;
  const dashMax = (b: any) => b.abilityOrder.findIndex((s: any) => s.ability.name === 'Flame Dash' && s.kind === 'tier3') + 1;
  // the charge sequences of the population the build's ability order comes from, best sequence's games
  const seqGames = (b: any) => {
    const rows = b.population.abilitySequenceKind === 'top' ? infA.top?.item_ability_order_stats : infA.item_ability_order_stats;
    return Math.max(0, ...chargeItems(b).flatMap((i: any) => (rows?.[String(i.item.id)] ?? []).map((r: any) => r.matches)));
  };
  const enough = (b: any) => seqGames(b) >= MIN_TOP_SEQ_MATCHES;
  const bad = builds.filter(
    (b) => charge(b) && (enough(b) ? !b.population.abilitySequenceItem || dashMax(b) === 0 || dashMax(b) > 10 : !!b.population.abilitySequenceItem),
  );
  check(
    'Infernus charge builds max Flame Dash by the 10th ability point (or keep the population order while charge data is under the threshold)',
    builds.some(charge) && bad.length === 0,
    builds
      .map(
        (b) =>
          `${b.name}: from ${b.population.abilitySequenceItem?.name ?? 'all games'}, Flame Dash maxed at point ${dashMax(b) || '-'}${
            charge(b) && !enough(b) ? ` (charge buyers' best sequence ${seqGames(b)} games < ${MIN_TOP_SEQ_MATCHES}: not followed yet)` : ''
          }`,
      )
      .join('; '),
  );
}

// Rank mix and pinned-player rules, on made-up inputs so they are checked whatever the snapshot holds.
{
  const inf = heroes.find((h: any) => h.id === 1);
  const infA = read('analytics/1.json');
  // high-rank rows cut to 1% of their games: under both thresholds, so the weighted mix must be used
  const cut = (rows: any[]) =>
    rows.map((r) => ({ ...r, wins: Math.floor(r.wins / 100), losses: Math.floor(r.losses / 100), matches: Math.floor(r.matches / 100) }));
  const thin = { ...infA, top: { ...infA.top, item_stats: cut(infA.top.item_stats), ability_order_stats: cut(infA.top.ability_order_stats), styles: [] } };
  const pop = choosePopulation(thin);
  const bad = thin.item_stats.filter((r: any) => {
    const h = thin.top.item_stats.find((x: any) => x.item_id === r.item_id);
    const got = pop.items.item_stats.find((x: any) => x.item_id === r.item_id);
    return !got || got.matches !== r.matches + (TOP_GAME_WEIGHT - 1) * (h?.matches ?? 0) || got.wins !== r.wins + (TOP_GAME_WEIGHT - 1) * (h?.wins ?? 0);
  });
  const seqKey = (r: any) => r.abilities.join(',');
  const seqBad = thin.ability_order_stats.filter((r: any) => {
    const h = thin.top.ability_order_stats.find((x: any) => seqKey(x) === seqKey(r));
    const got = pop.abilities.ability_order_stats.find((x: any) => seqKey(x) === seqKey(r));
    return !got || got.matches !== r.matches + (TOP_GAME_WEIGHT - 1) * (h?.matches ?? 0);
  });
  check(
    `rank mix: a hero under the high-rank thresholds uses all ranks with each Phantom+ game counted ${TOP_GAME_WEIGHT} times (items and sequences)`,
    pop.info.kind === 'weighted' &&
      pop.info.abilitySequenceKind === 'weighted' &&
      pop.info.topWeight === TOP_GAME_WEIGHT &&
      bad.length === 0 &&
      seqBad.length === 0,
    `${thin.item_stats.length} items, ${thin.ability_order_stats.length} sequences checked`,
  );
  const full = choosePopulation(infA);
  // items and sequences are decided separately: thin sequences only
  const seqOnly = choosePopulation({ ...infA, top: { ...infA.top, ability_order_stats: cut(infA.top.ability_order_stats) } });
  check(
    'rank mix: decided separately for items and ability sequences; a hero over a threshold stays Phantom+ only there',
    seqOnly.info.kind === full.info.kind && seqOnly.info.abilitySequenceKind === 'weighted' && seqOnly.items.item_stats === full.items.item_stats,
    `Infernus now: items ${full.info.kind}, ability order ${full.info.abilitySequenceKind}`,
  );

  // pinned player: 3 made-up games. He buys two items the stats build lacks in 2 of 3 games, a third in 1 of 3.
  const plain = generateBuilds({ hero: inf, abilities, items, analytics: { ...infA, top: { ...infA.top, styles: [] } } })[0];
  const inPlain = new Set(plain.items.map((x) => x.item.id));
  const usage = new Map<number, number>(infA.top.item_stats.map((r: any) => [r.item_id, r.matches]));
  const odd = items
    .filter(
      (i: any) => i.shopable && !i.disabled && i.cost > 0 && !inPlain.has(i.id) && i.item_tier >= 3 && i.component_items.length === 0 && !i.is_active_item,
    )
    .filter((i: any) => !items.some((o: any) => o.component_items.includes(i.class_name)))
    .sort((x: any, y: any) => (usage.get(x.id) ?? 0) - (usage.get(y.id) ?? 0) || x.id - y.id)
    .slice(0, 3);
  const sig = abilities.filter((a: any) => inf.abilities.includes(a.class_name)).map((a: any) => a.id);
  const orderA = [sig[0], sig[1], sig[2], sig[3], sig[0], sig[0], sig[0], sig[1], sig[1], sig[1], sig[2], sig[2], sig[2], sig[3], sig[3], sig[3]];
  const orderB = [sig[3], sig[2], sig[1], sig[0], ...orderA.slice(4)];
  const game = (n: number, start: number, order: number[], buys: any[]) => ({
    match_id: n,
    start_time: start,
    won: n % 2 === 1,
    items: [
      ...order.map((id, k) => ({ item_id: id, game_time_s: 30 + 60 * k, sold_time_s: 0 })),
      ...buys.map((it, k) => ({ item_id: it.id, game_time_s: 400 + 100 * k + n, sold_time_s: 0 })),
    ],
  });
  const T = PATCH_SINCE + 1000;
  const pinOf = (matches: any[]) => ({ account_id: 1, player: 'Test Player', min_unix_timestamp: PATCH_SINCE, matches });
  const three = pinOf([game(1, T, orderA, [odd[0], odd[1]]), game(2, T + 10, orderA, [odd[0], odd[1], odd[2]]), game(3, T + 20, orderB, [])]);
  const withPin = (pin: any) => generateBuilds({ hero: inf, abilities, items, analytics: { ...infA, top: { ...infA.top, styles: [] }, pin } })[0];
  const b3 = withPin(three);
  const ids3 = new Set(b3.items.map((x) => x.item.id));
  const at = (b: any, id: number) => b.items.find((x: any) => x.item.id === id)?.avgBuyTimeS;
  check(
    'pinned player: items he buys in two thirds of his games are in the build at his average buy time; a one-in-three item is not forced',
    ids3.has(odd[0].id) &&
      ids3.has(odd[1].id) &&
      !ids3.has(odd[2].id) &&
      Math.abs(at(b3, odd[0].id) - 401.5) < 1e-6 &&
      Math.abs(at(b3, odd[1].id) - 501.5) < 1e-6 &&
      b3.population.pin?.applied === true,
    `${odd.map((i: any) => i.name).join(', ')}; build ${b3.items.length} items`,
  );
  check('pinned player: the ability order is his most-used order (2 of 3 games)', b3.abilityOrder.map((x) => x.ability.id).join() === orderA.join());
  // a tie (one game each way): the most recent game's order
  const tie = withPin(pinOf([game(1, T, orderA, [odd[0]]), game(2, T + 10, orderB, [odd[0]])]));
  check("pinned player: on a tie the ability order is his most recent game's", tie.abilityOrder.map((x) => x.ability.id).join() === orderB.join());
  // one game, or games from before the window: not used, the build is the stats build
  const same = (x: any, y: any) =>
    x.items.map((i: any) => i.item.id).join() === y.items.map((i: any) => i.item.id).join() &&
    x.abilityOrder.map((s: any) => s.ability.id).join() === y.abilityOrder.map((s: any) => s.ability.id).join();
  const one = withPin(pinOf([game(1, T, orderB, [odd[0], odd[1]])]));
  const old = withPin(pinOf([game(1, PATCH_SINCE - 50, orderB, [odd[0]]), game(2, PATCH_SINCE - 20, orderB, [odd[0]]), game(3, T, orderB, [odd[0]])]));
  check(
    'pinned player: with fewer than 2 games since the patch the hero is built from the stats alone (older games never count)',
    same(one, plain) && same(old, plain) && one.population.pin?.applied === false && old.population.pin?.games === 1,
  );
}

// determinism
const a = execSync('npx tsx scripts/generate-cli.ts 1 --json').toString(),
  b = execSync('npx tsx scripts/generate-cli.ts 1 --json').toString();
check('rerun yields identical Infernus builds', a === b);

// corruption is hidden (src/features.ts): the generator still marks items to corrupt, but no exported in-game
// build text names it. Counted over every hero and style so the check runs on builds that do carry the marks.
{
  let marked = 0,
    total = 0;
  const leaks: string[] = [];
  for (const hero of heroes) {
    for (const b of generateBuilds({ hero, abilities, items, analytics: read(`analytics/${hero.id}.json`) })) {
      total++;
      if (b.items.some((x) => x.corrupt)) marked++;
      const text = JSON.stringify(toGameBuildJson(b, hero));
      if (!SHOW_CORRUPTION && /corrupt/i.test(text)) leaks.push(`${hero.name} ${b.name}`);
    }
  }
  check(
    SHOW_CORRUPTION ? 'corruption shown (SHOW_CORRUPTION on): export text may name it' : 'corruption hidden: no exported build text mentions corrupting items',
    SHOW_CORRUPTION || leaks.length === 0,
    `${total} builds, ${marked} with generator corrupt marks; leaking: ${leaks.join(', ') || 'none'}`,
  );
}

// validation report for every hero with a held-out panel
const heroAgreement: { hero: string; agreement: number; consensus: number }[] = [];
for (const hero of heroes) {
  const sets = vsets.filter((v) => v.hero_id === hero.id);
  if (!sets.length) continue;
  const builds = generateBuilds({ hero, abilities, items, analytics: read(`analytics/${hero.id}.json`) });
  const panel = sets.map((set) => ({ set, core: computeCoreSet(read(set.file), items) }));
  let ok = true;
  const why: string[] = [];
  for (const bld of builds) {
    const val = validateAgainstPanel(bld, panel);
    const okB =
      val.players.length === sets.length &&
      val.agreement >= 0 &&
      val.agreement <= 1 &&
      val.players.every(
        (p) => p.validation.agreement >= 0 && p.validation.agreement <= 1 && bld.items.every((i) => typeof val.consensusBadges[i.item.id] === 'number'),
      );
    if (!okB) {
      ok = false;
      why.push(bld.name);
    }
  }
  const across = panelAgreementAcrossBuilds(builds, panel);
  const cons = consensusAgreement(builds, panel);
  heroAgreement.push({ hero: hero.name, agreement: across.agreement, consensus: cons.agreement });
  const styleNote =
    builds.length > 1
      ? `; ${builds.length} builds (${builds.map((b) => `${b.name} ${across.perRep.filter((r) => r.buildKey === b.key).length} reps`).join(', ')})`
      : '';
  check(
    `${hero.name}: panel of ${sets.length} (${sets.map((s) => s.player).join(', ')}) agreement in [0,1] + badges`,
    ok,
    ok ? `agreement ${(across.agreement * 100).toFixed(0)}% (consensus ${(cons.agreement * 100).toFixed(0)}%)${styleNote}` : why.join('; '),
  );
}
const EARLIER_MEDIAN = 0.76; // median panel agreement before the 11-30-2026 refresh (README, 09-29 window)
if (heroAgreement.length) {
  const sorted = [...heroAgreement].sort((x, y) => x.agreement - y.agreement);
  const med = sorted[Math.floor(sorted.length / 2)].agreement;
  const mean = heroAgreement.reduce((a, h) => a + h.agreement, 0) / heroAgreement.length;
  console.log(
    `panel agreement per hero: ${[...heroAgreement]
      .sort((x, y) => x.hero.localeCompare(y.hero))
      .map((h) => `${h.hero} ${(h.agreement * 100).toFixed(0)}%`)
      .join(', ')}`,
  );
  console.log(
    `median panel agreement across heroes: ${(med * 100).toFixed(0)}% (earlier ${(EARLIER_MEDIAN * 100).toFixed(0)}%${Math.round(med * 100) < EARLIER_MEDIAN * 100 ? `; below ${(EARLIER_MEDIAN * 100).toFixed(0)}%` : ''}), mean ${(mean * 100).toFixed(1)}%  (lowest: ${sorted
      .slice(0, 5)
      .map((h) => `${h.hero} ${(h.agreement * 100).toFixed(0)}%`)
      .join(', ')})`,
  );
  const cs = [...heroAgreement].sort((x, y) => x.consensus - y.consensus);
  const cmed = cs[Math.floor(cs.length / 2)].consensus,
    cmean = heroAgreement.reduce((a, h) => a + h.consensus, 0) / heroAgreement.length;
  console.log(
    `median consensus agreement (items core for >=2 reps): ${(cmed * 100).toFixed(0)}%, mean ${(cmean * 100).toFixed(1)}%  (lowest: ${cs
      .slice(0, 5)
      .map((h) => `${h.hero} ${(h.consensus * 100).toFixed(0)}%`)
      .join(', ')}). Ceiling from the panel itself: npx tsx scripts/ceiling.ts`,
  );
}

// pinned players (VALIDATION_PINS in fetch-data, e.g. Mikaels on Shiv): the biggest weight in the panel, and the
// build's ability order and items set beside theirs. Report only: nothing here changes the build.
for (const set of vsets.filter((v) => v.selection?.pinned)) {
  const hero = heroes.find((h: any) => h.id === set.hero_id);
  const others = vsets.filter((v) => v.hero_id === set.hero_id && v.account_id !== set.account_id);
  const top = Math.max(0, ...others.map((v) => v.selection?.score ?? 0));
  check(
    `${hero.name}: pinned ${set.player} (${set.account_id}) is in the panel with the largest weight`,
    (set.selection?.score ?? 0) > top,
    `score ${set.selection?.score} vs next ${top}`,
  );
  const analytics = read(`analytics/${hero.id}.json`);
  const sig = abilities.filter((a: any) => hero.abilities.includes(a.class_name));
  const sigIds = new Set<number>(sig.map((a: any) => a.id));
  const nameOf = (id: number) => sig.find((a: any) => a.id === id)?.name ?? String(id);
  const short = (ids: number[]) => ids.map(nameOf).join(' > ');
  check(
    `${hero.name}: ${set.player}'s games are in the hero's analytics file for the generator`,
    analytics.pin?.account_id === set.account_id,
    `${analytics.pin?.matches?.length ?? 0} games since the patch`,
  );
  if (!analytics.pin) continue;
  const catalog = new Map<number, any>(items.filter((i: any) => i.shopable && !i.disabled && i.cost > 0).map((i: any) => [i.id, i]));
  const prof = pinProfile(analytics.pin, catalog, sigIds)!;
  const { order: most, follow, games } = pinAbilityOrder(analytics.pin, sigIds);
  console.log(
    `${hero.name} ability order, ${set.player}'s most-used in ${games} games since the ${PATCH_NAME} patch (${follow} follow it all the way): ${short(most)}`,
  );
  const panel = [...others, set].map((v) => ({ set: v, core: computeCoreSet(read(v.file), items) }));
  const builds = generateBuilds({ hero, abilities, items, analytics });
  // the pinned build is the main one: the only build, or the style keyed 'main'
  const main = builds.find((b) => !b.population.style || b.population.style.key === 'main') ?? builds[0];
  for (const b of builds) {
    const mine = b.abilityOrder.map((x) => x.ability.id);
    const same = most.filter((id, i) => mine[i] === id).length;
    if (b !== main) console.log(`${hero.name} ${b.name} is another style, built from the stats and not from ${set.player}; shown for comparison only:`);
    console.log(`${hero.name} ${b.name} ability order: ${short(mine)}`);
    console.log(`${hero.name} ${b.name}: ${same} of ${most.length} ability points match ${set.player}'s most-used order`);
    const val = validateAgainstPanel(b, panel);
    const pv = val.players.find((p) => p.set.account_id === set.account_id)!;
    const inBuild = new Set(b.items.map((x) => x.item.id));
    const lacks = prof.items.filter((p) => !inBuild.has(p.item.id));
    console.log(
      `${hero.name} ${b.name} items: ${set.player} buys in two thirds of his ${prof.games} games (${prof.items.length} items), build lacks: ${lacks.map((p) => `${p.item.name} ${p.games}/${prof.games}`).join(', ') || 'nothing'}`,
    );
    console.log(
      `${hero.name} ${b.name} items: ${set.player} buys (core set), build lacks: ${pv.validation.missingCore.map((c) => `${c.item.name} ${(c.frequency * 100).toFixed(0)}%`).join(', ') || 'nothing'}; in build, not core for ${set.player}: ${
        b.items
          .filter((x) => !pv.validation.badges[x.item.id])
          .map((x) => x.item.name)
          .join(', ') || 'nothing'
      }; agreement with ${set.player} ${(pv.validation.agreement * 100).toFixed(0)}%`,
    );
    if (b !== main) continue;
    const agrees = val.players.map((p) => ({ player: p.set.player, a: p.validation.agreement, pinned: p.set.account_id === set.account_id }));
    const lowest = Math.min(...agrees.filter((x) => !x.pinned).map((x) => x.a));
    const list = agrees.map((x) => `${x.player} ${(x.a * 100).toFixed(0)}%`).join(', ');
    if (prof.applied) {
      check(
        `${hero.name} ${b.name}: built from ${set.player}'s ${prof.games} games: all ${most.length} ability points match his most-used order`,
        most.length > 0 && same === most.length,
        `${same} of ${most.length}`,
      );
      check(`${hero.name} ${b.name}: has every item ${set.player} buys in two thirds of his games`, lacks.length === 0, `${prof.items.length} items`);
      check(`${hero.name} ${b.name}: ${set.player}'s agreement is not the panel's lowest`, pv.validation.agreement > lowest, list);
    } else {
      console.log(`${hero.name} ${b.name}: ${set.player} has ${prof.games} game(s) since the patch, under 2: built from the stats alone (panel: ${list})`);
      check(`${hero.name} ${b.name}: too few games from ${set.player}, so the build does not use them`, b.population.pin?.applied === false);
    }
  }
}

console.log(`\nsnapshot fetched ${manifest.fetched_at}; ${fails} failure(s)`);
process.exit(fails ? 1 : 0);
