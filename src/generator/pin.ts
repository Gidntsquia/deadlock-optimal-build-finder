// Pinned player (fetch-data VALIDATION_PINS, e.g. Mikaels on Shiv): the hero's main build is made from his own
// games since the patch first, and the aggregate stats only fill what is left. This is the one place the
// generator reads a single player's games; they come in through the hero's analytics file (`pin`).
import type { Item, PinGames } from '../types';

/** An item joins the build when he bought it in at least this share of his games (2 of 3). */
export const PIN_ITEM_SHARE: [number, number] = [2, 3];
/** With fewer games than this the hero is built from the stats alone. */
export const PIN_MIN_GAMES = 2;
/** He counts as selling an item for room when he sold it (not upgraded it) in at least half the games he bought it. */
export const PIN_SOLD_SHARE = 0.5;

export interface PinItem {
  item: Item;
  games: number;
  avgBuyTimeS: number;
  sold: boolean;
}
export interface PinProfile {
  player: string;
  games: number;
  wins: number;
  /** false: too few games, the build ignores him */
  applied: boolean;
  /** items bought in two thirds of his games, by his average buy time */
  items: PinItem[];
  /** his most-used ability order (ability ids, one per point) */
  order: number[];
  /** games that follow `order` from the first point to the last */
  orderGames: number;
}

/** Each game's ability points in time order: one row per signature ability point, at most 4 per ability. */
export function pinSequences(pin: PinGames, sigIds: Set<number>): { seq: number[]; start: number }[] {
  return pin.matches
    .map((m) => {
      const n = new Map<number, number>();
      const seq = [...m.items]
        .filter((x) => sigIds.has(x.item_id))
        .sort((x, y) => x.game_time_s - y.game_time_s)
        .map((x) => x.item_id)
        .filter((id) => (n.set(id, (n.get(id) ?? 0) + 1).get(id) ?? 0) <= 4)
        .slice(0, 16);
      return { seq, start: m.start_time };
    })
    .filter((q) => q.seq.length > 0);
}

/**
 * Most-used order: point by point, the most common next point among the games that follow the order so far.
 * On a tie, the point his most recent such game took.
 */
export function pinAbilityOrder(pin: PinGames, sigIds: Set<number>): { order: number[]; follow: number; games: number } {
  const seqs = pinSequences(pin, sigIds).sort((a, b) => b.start - a.start);
  const order: number[] = [];
  let pool = seqs;
  for (let k = 0; k < 16; k++) {
    const counts = new Map<number, number>();
    for (const q of pool) if (q.seq[k] !== undefined) counts.set(q.seq[k], (counts.get(q.seq[k]) ?? 0) + 1);
    if (!counts.size) break;
    const best = Math.max(...counts.values());
    // pool is newest first: the first game whose next point is one of the most common decides a tie
    const next = pool.find((q) => q.seq[k] !== undefined && counts.get(q.seq[k]) === best)!.seq[k];
    order.push(next);
    pool = pool.filter((q) => q.seq[k] === next);
  }
  return { order, follow: order.length ? pool.length : 0, games: seqs.length };
}

export function pinProfile(pin: PinGames | undefined, catalog: Map<number, Item>, sigIds: Set<number>): PinProfile | null {
  if (!pin) return null;
  const since = pin.min_unix_timestamp ?? 0;
  const games = pin.matches.filter((m) => m.start_time >= since);
  const base = { player: pin.player, games: games.length, wins: games.filter((m) => m.won).length };
  if (games.length < PIN_MIN_GAMES) return { ...base, applied: false, items: [], order: [], orderGames: 0 };
  const acc = new Map<number, { n: number; t: number; sold: number }>();
  for (const m of games) {
    const bought = m.items.filter((x) => catalog.has(x.item_id));
    const seen = new Set<number>();
    for (const it of [...bought].sort((x, y) => x.game_time_s - y.game_time_s)) {
      if (seen.has(it.item_id)) continue; // first purchase only
      seen.add(it.item_id);
      const a = acc.get(it.item_id) ?? { n: 0, t: 0, sold: 0 };
      a.n++;
      a.t += it.game_time_s;
      if (it.sold_time_s > 0) {
        // the game records an upgrade as selling the component at the moment the upgrade is bought
        const cls = catalog.get(it.item_id)!.class_name;
        const upgraded = bought.some((o) => catalog.get(o.item_id)!.component_items.includes(cls) && Math.abs(o.game_time_s - it.sold_time_s) <= 2);
        if (!upgraded) a.sold++;
      }
      acc.set(it.item_id, a);
    }
  }
  const [num, den] = PIN_ITEM_SHARE;
  const items: PinItem[] = [...acc]
    .filter(([, a]) => a.n * den >= games.length * num)
    .map(([id, a]) => ({ item: catalog.get(id)!, games: a.n, avgBuyTimeS: a.t / a.n, sold: a.sold / a.n >= PIN_SOLD_SHARE }))
    .sort((x, y) => x.avgBuyTimeS - y.avgBuyTimeS || x.item.cost - y.item.cost || x.item.id - y.item.id);
  const ab = pinAbilityOrder({ ...pin, matches: games }, sigIds);
  return { ...base, applied: true, items, order: ab.order, orderGames: ab.follow };
}
