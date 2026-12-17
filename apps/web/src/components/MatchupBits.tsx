import { useContext } from 'react';
import { gameKillerName, gameMapName, isSeriesSettled, seriesScore, winnerTrailsSeries, type AB, type Matchup } from '@dto/core';
import { useI18n } from '../i18n';
import { shortMatchupLabel, sideName } from '../lib/format';
import { OpenInputContext } from '../lib/openInput';
import { useStream } from '../lib/streamContext';
import { useConfirmRetarget } from '../lib/useConfirmRetarget';

/** Declare (or clear) the matchup winner. Declarations are explicit staff actions; hints never name a winner. */
export function DeclareMatchupWinner({ m, disabled }: { m: Matchup; disabled: boolean }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const confirmRetarget = useConfirmRetarget();
  const declare = (winner: AB | null) => {
    if (winner === m.declaredWinner) return;
    const after = { ...s.state, matchups: { ...s.state.matchups, [m.id]: { ...m, declaredWinner: winner } } };
    if (confirmRetarget(after)) void s.append([{ type: 'matchup.declareWinner', payload: { matchupId: m.id, winner } }]);
  };
  return (
    <>
      <div className="field" role="group" aria-label={t('input.declareMatchup')}>
        <span>{t('input.declareMatchup')}</span>
        <div className="row tight wrap">
          {(['a', 'b'] as const).map((side) => (
            <button
              key={side}
              type="button"
              disabled={disabled}
              className={m.declaredWinner === side ? 'btn-win' : ''}
              aria-pressed={m.declaredWinner === side}
              onClick={() => declare(side)}
            >
              {sideName(s.state, m, side, lang, side.toUpperCase())}
            </button>
          ))}
          <button type="button" className="btn-ghost" disabled={disabled || m.declaredWinner === null} onClick={() => declare(null)}>
            {t('input.clearWinner')}
          </button>
        </div>
      </div>
      {!m.declaredWinner && isSeriesSettled(m) && <p className="notice">{t('input.matchupUndeclared')}</p>}
      {winnerTrailsSeries(m) && <p className="notice warn">{t('input.winnerTrails')}</p>}
    </>
  );
}

/** Results are declared in the input console; other staff tabs link there. */
export function OpenInInput({ m }: { m: Matchup }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const open = useContext(OpenInputContext);
  if (!open) return null;
  return (
    <button type="button" className="btn-sm" onClick={() => open(m.id)} aria-label={`${t('matchups.openInput')}: ${shortMatchupLabel(s.state, m, lang)}`}>
      {t('matchups.openInput')}
    </button>
  );
}

/** Killer and/or map of every game in the series, one line per game; "—" where not set. */
export function GamePickList({ m, killer, map }: { m: Matchup; killer: boolean; map: boolean }) {
  const { t, lang } = useI18n();
  return (
    <ul className="game-picks small">
      {m.games.map((g, i) => (
        <li key={i}>
          <span className="muted">{t('input.game', { n: i + 1 })}</span>{' '}
          {[...(killer ? [gameKillerName(g, lang)] : []), ...(map ? [gameMapName(g, lang)] : [])].map((name) => name || t('common.none')).join(' · ')}
        </li>
      ))}
    </ul>
  );
}

export function SeriesScore({ m }: { m: Matchup }) {
  const sc = seriesScore(m);
  return (
    <span className="series mono">
      {sc.a}–{sc.b}
      {sc.draws ? ` (${sc.draws}D)` : ''}
    </span>
  );
}
