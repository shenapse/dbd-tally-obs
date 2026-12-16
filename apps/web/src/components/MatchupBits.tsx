import { seriesScore, type AB, type Matchup } from '@dto/core';
import { useI18n } from '../i18n';
import { sideName } from '../lib/format';
import { useStream } from '../lib/streamContext';

/** Declare (or clear) the matchup winner. Declarations are explicit staff actions. */
export function DeclareMatchupWinner({ m, compact }: { m: Matchup; compact?: boolean }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const declare = (winner: AB | null) => s.append([{ type: 'matchup.declareWinner', payload: { matchupId: m.id, winner } }]);
  return (
    <div className={`row ${compact ? 'tight' : ''}`} title={t('matchups.declare')}>
      {(['a', 'b'] as const).map((side) => (
        <button
          key={side}
          type="button"
          className={`btn-sm ${m.declaredWinner === side ? 'btn-win' : ''}`}
          aria-pressed={m.declaredWinner === side}
          onClick={() => declare(m.declaredWinner === side ? null : side)}
        >
          {compact ? side.toUpperCase() : `★ ${sideName(s.state, m, side, lang, t('common.tbd'))}`}
        </button>
      ))}
      {m.declaredWinner && !compact && (
        <button type="button" className="btn-sm btn-ghost" onClick={() => declare(null)}>
          {t('common.clear')}
        </button>
      )}
    </div>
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
