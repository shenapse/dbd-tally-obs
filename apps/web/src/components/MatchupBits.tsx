import { useContext, useEffect, useRef, useState } from 'react';
import { gameKillerName, gameMapName, isSeriesSettled, seriesScore, winnerTrailsSeries, type AB, type Matchup } from '@dto/core';
import { useI18n } from '../i18n';
import { shortMatchupLabel, sideName } from '../lib/format';
import { OpenInputContext } from '../lib/openInput';
import { useStream } from '../lib/streamContext';
import { useConfirmRetarget } from '../lib/useConfirmRetarget';

/**
 * Declare (or clear) the matchup winner, in a card of its own. Once the matchup looks finished and no winner is declared,
 * the card stands out as a call to action; a declared winner is shown large, with the buttons behind "Change".
 * Declarations are explicit staff actions; hints never name a winner.
 */
export function DeclareMatchupWinner({ m, disabled }: { m: Matchup; disabled: boolean }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const confirmRetarget = useConfirmRetarget();
  const [changing, setChanging] = useState(false);
  const changeRef = useRef<HTMLButtonElement>(null);
  const [refocus, setRefocus] = useState(false);
  // The focused button goes away with the buttons; hand focus back to "Change".
  useEffect(() => {
    if (!refocus) return;
    changeRef.current?.focus();
    setRefocus(false);
  }, [refocus]);

  const name = (side: AB) => sideName(s.state, m, side, lang, side.toUpperCase());
  const done = () => {
    setChanging(false);
    setRefocus(true);
  };
  const declare = async (winner: AB | null) => {
    if (winner === m.declaredWinner) return done();
    const after = { ...s.state, matchups: { ...s.state.matchups, [m.id]: { ...m, declaredWinner: winner } } };
    if (!confirmRetarget(after)) return;
    if (await s.append([{ type: 'matchup.declareWinner', payload: { matchupId: m.id, winner } }])) done();
  };
  const cta = !m.declaredWinner && isSeriesSettled(m);
  const showButtons = !m.declaredWinner || changing;

  return (
    <section className={`card winner-card ${cta ? 'winner-cta' : ''} ${m.declaredWinner ? 'winner-done' : ''}`} aria-labelledby={`winner-${m.id}`}>
      <div className="row wrap between">
        <h3 id={`winner-${m.id}`}>
          {m.declaredWinner ? (
            <>
              <span className="trophy" aria-hidden="true" />
              {t('input.winnerIs', { name: name(m.declaredWinner) })}
            </>
          ) : (
            t('input.declareMatchup')
          )}
        </h3>
        {m.declaredWinner && !changing && !disabled && (
          <button ref={changeRef} type="button" className="btn-sm" aria-label={t('input.changeWinnerAria')} onClick={() => setChanging(true)}>
            {t('input.changeWinner')}
          </button>
        )}
      </div>
      {cta && <p className="winner-lead">{t('input.matchupUndeclared')}</p>}
      {showButtons && (
        <div className="row tight wrap winner-buttons" role="group" aria-label={t('input.declareMatchup')}>
          {(['a', 'b'] as const).map((side) => (
            <button
              key={side}
              type="button"
              disabled={disabled}
              autoFocus={changing && m.declaredWinner === side}
              className={m.declaredWinner === side ? 'btn-win' : cta ? 'btn-primary' : ''}
              aria-pressed={m.declaredWinner === side}
              onClick={() => void declare(side)}
            >
              {t('input.teamWins', { name: name(side) })}
            </button>
          ))}
          {m.declaredWinner && (
            <button type="button" className="btn-ghost" disabled={disabled} onClick={() => void declare(null)}>
              {t('input.clearWinner')}
            </button>
          )}
          {changing && (
            <button type="button" className="btn-ghost" onClick={done}>
              {t('common.cancel')}
            </button>
          )}
        </div>
      )}
      {winnerTrailsSeries(m) && <p className="notice warn">{t('input.winnerTrails')}</p>}
    </section>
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

/** Killer and/or map of every set in the matchup, one line per set; "—" where not set. */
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
