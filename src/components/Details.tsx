import type { Build } from '../types';
import { consensusThreshold, type PanelValidation } from '../validation/heldout';
import { fmtSouls } from '../text';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from './ui/dialog';
import { SHOW_CORRUPTION } from '../features';

const pct = (n: number, d = 0) => `${(n * 100).toFixed(d)}%`;
const PHASE = { early: 'Early', mid: 'Mid', late: 'Late' } as const;

// The one place numbers live: where the build comes from, how it compares to top players, and the per-item figures.
export function Details({
  build,
  panel,
  heroName,
  windowDays,
  sinceDate,
  panelOldestDate,
  fetchedDate,
}: {
  build: Build;
  panel: PanelValidation | null;
  heroName: string;
  windowDays?: number;
  /** set when this hero's data starts at a patch rather than the snapshot's rolling window */
  sinceDate?: string | null;
  /** day of the oldest game in this hero's panel check */
  panelOldestDate?: string | null;
  fetchedDate: string | null;
}) {
  const reps = panel?.players.length ?? 0;
  const need = consensusThreshold(reps);
  const pop = build.population;
  const support = build.abilityOrderSupport;
  // each player's share of the match score: the same selection-score weights validateAgainstPanel uses
  const scores = panel?.players.map((p) => p.set.selection?.score ?? 0) ?? [];
  const weighted = scores.length > 0 && scores.every((s) => s > 0);
  const totalScore = scores.reduce((a, s) => a + s, 0);
  const weightOf = (i: number) => (weighted ? scores[i] / totalScore : reps ? 1 / reps : 0);
  const pinned = panel?.players.filter((p) => p.set.selection?.pinned) ?? [];
  return (
    <Dialog>
      <DialogTrigger className="pill quiet details-btn">Details</DialogTrigger>
      <DialogContent className="sheet sheet-content wide details max-[899px]:translate-none" aria-describedby={undefined}>
        <DialogTitle asChild>
          <h2 className="sheet-title">
            {heroName} - {build.name}
          </h2>
        </DialogTitle>
        <p>{build.tagline}</p>
        <p className="source">
          {pop.kind === 'top'
            ? `From ${pop.matches.toLocaleString()} high-rank matches (Phantom and above).`
            : pop.kind === 'weighted'
              ? `From ${pop.matches.toLocaleString()} matches, all ranks, with each Phantom-and-above game counted ${pop.topWeight ?? 4} times (too few high-rank games for this hero yet).`
              : `From ${pop.matches.toLocaleString()} matches, all ranks (not enough high-rank games for this hero).`}{' '}
          {sinceDate ? `Games since the ${sinceDate} patch` : windowDays ? `Last ${windowDays} days` : ''}
          {fetchedDate ? `, data from ${fetchedDate}.` : ''}
        </p>
        {pop.pin && (
          <p className="pin-source">
            {pop.pin.applied
              ? `Built from ${pop.pin.player}'s own games first: the ${pop.pin.items} items ${pop.pin.player} bought in at least two thirds of ${pop.pin.games} games since the patch, bought when ${pop.pin.player} buys them, and ${pop.pin.player}'s ability order. The stats fill the rest.`
              : `${pop.pin.player} has ${pop.pin.games} ${pop.pin.games === 1 ? 'game' : 'games'} on ${heroName} since the patch, too few to build from, so this build comes from the stats alone.`}
          </p>
        )}
        <p>
          {build.items.length} items, <span className="souls">{fmtSouls(build.totalCost)}</span>
        </p>

        {panel && reps > 0 && (
          <>
            <h3>Validation vs. top players</h3>
            <div className="big agreement">
              {pct(panel.agreement)} match with {reps} top {heroName} {reps === 1 ? 'player' : 'players'}
            </div>
            {panelOldestDate && <p className="panel-oldest">Oldest game in this check: {panelOldestDate}.</p>}
            {panel.missingConsensus.length > 0 && (
              <p>
                Not in this build:{' '}
                {panel.missingConsensus.map((c) => `${c.item.name} (${c.reps} of ${reps} players, ${pct(c.frequency)} of their games)`).join(', ')}
              </p>
            )}
            <div className="details-scroll">
              <table className="panel-table">
                <thead>
                  <tr>
                    <th>Player</th>
                    <th>Games (wins)</th>
                    <th>Lifetime</th>
                    <th>Agree</th>
                    <th>Core</th>
                    <th>Weight</th>
                  </tr>
                </thead>
                <tbody>
                  {panel.players.map((p, i) => (
                    <tr key={p.set.account_id} data-pinned={p.set.selection?.pinned ? 'true' : undefined}>
                      <td>
                        {p.set.player}
                        {p.set.selection?.pinned ? ' (main check)' : ''}
                      </td>
                      <td>
                        {p.core.matches} ({p.core.wins})
                      </td>
                      <td>{p.set.selection?.total_hero_matches ?? '-'}</td>
                      <td>{pct(p.validation.agreement)}</td>
                      <td>
                        {p.validation.sharedCount}/{p.core.core.length}
                      </td>
                      <td>{pct(weightOf(i))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pinned.map((p) => {
              const extra = build.items.filter((b) => !p.validation.badges[b.item.id]).map((b) => b.item.name);
              return (
                <p key={p.set.account_id} className="pinned-diff">
                  {p.set.player} is the main check for this hero and weighs the most. {p.set.player} buys, this build lacks:{' '}
                  {p.validation.missingCore.map((c) => `${c.item.name} (${pct(c.frequency)} of games)`).join(', ') || 'nothing'}. In this build, not core for{' '}
                  {p.set.player}: {extra.join(', ') || 'nothing'}.
                </p>
              );
            })}
            <p>
              A player's core set is every item they bought in 30% or more of their sampled games (wins count 1.5x). Match is the average over players
              {reps > 1 ? ', weighted by how representative each player is' : ''}.{' '}
              {pop.pin?.applied
                ? `This build is made from ${pop.pin.player}'s games first; the other players' games are only used to check it.`
                : 'The build is not made from this data. It is only checked against it.'}
            </p>
          </>
        )}

        <h3>Ability order</h3>
        <p className="ability-support">
          {pop.pin?.applied && support
            ? `${pop.pin.player}'s most-used order in ${pop.pin.games} games since the patch (${pop.pin.orderGames} followed it from the first point to the last), ${pct(support.winRate, 1)} win rate.`
            : support
              ? `Most successful sequence in ${pop.abilitySequenceKind === 'top' ? 'high-rank' : pop.abilitySequenceKind === 'weighted' ? `all-rank data with each high-rank game counted ${pop.topWeight ?? 4} times` : 'all-rank'}${pop.abilitySequenceKind === 'weighted' ? '' : ' data'}${pop.abilitySequenceItem ? ` from games where ${pop.abilitySequenceItem.name} was bought` : ''}: ${support.matches.toLocaleString()} matches, ${pct(support.winRate, 1)} win rate.`
              : 'No sequence data. Default unlock order.'}
        </p>

        <h3>Items</h3>
        <div className="details-scroll">
          <table className="item-table">
            <thead>
              <tr>
                <th>Item</th>
                <th>Buy</th>
                <th>Phase</th>
                <th>Cost</th>
                <th>Total</th>
                <th>Bought</th>
                <th>Win rate</th>
                <th>Score</th>
                {reps > 0 && <th>Core</th>}
              </tr>
            </thead>
            <tbody>
              {build.items.map((b) => {
                const core = (panel?.consensusBadges[b.item.id] ?? 0) >= need;
                return (
                  <tr key={b.item.id} title={b.reasons.join('; ')} data-core={reps > 0 ? String(core) : undefined}>
                    <td>
                      {b.item.name}
                      {b.upgradesFrom ? ` (from ${b.upgradesFrom.name})` : ''}
                      {b.sellFor ? ` (sell for ${b.sellFor.name}${b.sellRate !== undefined ? `; ${pct(b.sellRate)} of top players sell it` : ''})` : ''}
                      {SHOW_CORRUPTION && b.corrupt
                        ? ` (corrupt #${b.corrupt.rank}: ${pct(b.corrupt.corruptedWinRate, 1)} win rate corrupted vs ${pct(b.corrupt.normalWinRate, 1)} normal over ${b.corrupt.matches.toLocaleString()} games of 30+ min, all ranks)`
                        : ''}
                      {b.imbueOn
                        ? ` (imbue on ${b.imbueOn.ability.name}${b.imbueOn.builds ? `: ${b.imbueOn.builds} of the hero's top published builds do` : ': no published build names one, so the first ability the order maxes'})`
                        : ''}
                    </td>
                    <td>{b.order}</td>
                    <td>{PHASE[b.phase]}</td>
                    <td>{fmtSouls(b.paidCost)}</td>
                    <td>{fmtSouls(b.runningTotal)}</td>
                    <td>{pct(b.usageRate)}</td>
                    <td>{pct(b.winRate, 1)}</td>
                    <td>{b.score.toFixed(2)}</td>
                    {reps > 0 && (
                      <td>
                        {panel?.consensusBadges[b.item.id] ?? 0}/{reps}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p>
          Score ranks an item against the other choices for that buy step, from its win rate and how often it is bought.
          {reps > 0 ? ` Core is how many of the top players have the item in their core set (${need} of ${reps} marks it core).` : ''}
        </p>
        <p>
          Data from <a href="https://deadlock-api.com">deadlock-api.com</a>. How builds are put together:{' '}
          <a href="https://github.com/Gidntsquia/deadlock-optimal-build-finder#readme">README</a>.
        </p>
      </DialogContent>
    </Dialog>
  );
}
