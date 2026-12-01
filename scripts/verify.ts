// Verifies the acceptance criteria that can be checked without a browser.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { generateBuilds } from '../src/generator';
import { MIN_TOP_SEQ_MATCHES } from '../src/generator/stats';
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
  check(
    `${v.player} ${v.hero}: >=5 matches, all with purchases`,
    z.matches.length >= 5 && z.matches.every((m: any) => m.items.length > 0),
    `${z.matches.length} matches`,
  );
  check(
    `${v.player} ${v.hero}: matchmaking-only, hero matches`,
    z.hero_id === v.hero_id && z.account_id === v.account_id && z.matches.every((m: any) => [1, 2, 4].includes(m.match_mode) && m.game_mode === 1),
  );
}

// generator must not reference any held-out player or snapshot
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
if (heroAgreement.length) {
  const sorted = [...heroAgreement].sort((x, y) => x.agreement - y.agreement);
  const med = sorted[Math.floor(sorted.length / 2)].agreement;
  const mean = heroAgreement.reduce((a, h) => a + h.agreement, 0) / heroAgreement.length;
  console.log(
    `median panel agreement across heroes: ${(med * 100).toFixed(0)}%, mean ${(mean * 100).toFixed(1)}%  (lowest: ${sorted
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
  const data = read(set.file);
  const sig = abilities.filter((a: any) => hero.abilities.includes(a.class_name));
  const sigIds = new Set(sig.map((a: any) => a.id));
  const nameOf = (id: number) => sig.find((a: any) => a.id === id)?.name ?? String(id);
  // each game's ability points in time order (a point = one row for a signature ability: unlock, then tiers 1-3)
  const seqs: number[][] = data.matches
    .map((m: any) =>
      [...m.items]
        .filter((x: any) => sigIds.has(x.item_id))
        .sort((x: any, y: any) => x.game_time_s - y.game_time_s)
        .map((x: any) => x.item_id),
    )
    .map((q: number[]) => {
      const n = new Map<number, number>();
      return q.filter((id) => (n.set(id, (n.get(id) ?? 0) + 1).get(id) ?? 0) <= 4).slice(0, 16);
    })
    .filter((q: number[]) => q.length > 0);
  // most-used order: step by step, the most common next point among his games that follow the order so far
  const most: number[] = [];
  let pool = seqs;
  for (let k = 0; k < 16; k++) {
    const counts = new Map<number, number>();
    for (const q of pool) if (q[k] !== undefined) counts.set(q[k], (counts.get(q[k]) ?? 0) + 1);
    if (!counts.size) break;
    const next = [...counts].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0][0];
    most.push(next);
    pool = pool.filter((q) => q[k] === next);
  }
  const short = (ids: number[]) => ids.map(nameOf).join(' > ');
  console.log(
    `${hero.name} ability order, ${set.player}'s most-used in ${seqs.length} games since ${new Date(manifest.min_unix_timestamp * 1000).toISOString().slice(0, 10)} (${pool.length} follow it all the way): ${short(most)}`,
  );
  const panel = [...others, set].map((v) => ({ set: v, core: computeCoreSet(read(v.file), items) }));
  for (const b of generateBuilds({ hero, abilities, items, analytics: read(`analytics/${hero.id}.json`) })) {
    const mine = b.abilityOrder.map((x) => x.ability.id);
    const same = mine.filter((id, i) => most[i] === id).length;
    console.log(`${hero.name} ${b.name} ability order: ${short(mine)}`);
    console.log(`${hero.name} ${b.name}: ${same} of ${Math.max(mine.length, most.length)} ability points match ${set.player}'s most-used order`);
    const pv = validateAgainstPanel(b, panel).players.find((p) => p.set.account_id === set.account_id)!;
    console.log(
      `${hero.name} ${b.name} items: ${set.player} buys, build lacks: ${pv.validation.missingCore.map((c) => `${c.item.name} ${(c.frequency * 100).toFixed(0)}%`).join(', ') || 'nothing'}; in build, not core for ${set.player}: ${
        b.items
          .filter((x) => !pv.validation.badges[x.item.id])
          .map((x) => x.item.name)
          .join(', ') || 'nothing'
      }; agreement with ${set.player} ${(pv.validation.agreement * 100).toFixed(0)}%`,
    );
  }
}

console.log(`\nsnapshot fetched ${manifest.fetched_at}; ${fails} failure(s)`);
process.exit(fails ? 1 : 0);
