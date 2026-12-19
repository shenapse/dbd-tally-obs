import { compareGame, formatPenalty, text, type AB, type ComparedMetric, type GameWinner, type Matchup } from '@dto/core';
import { useI18n } from '../../i18n';
import { formatMetric, sideColor, sideName } from '../../lib/format';
import { halfKey, resetCollapsed } from '../../lib/halfCollapse';
import { useNow, useStream } from '../../lib/streamContext';
import { useToast } from '../../lib/toast';
import { useHookCheck } from '../../lib/useHookCheck';

/**
 * Both teams' stats for one game side by side, with the winner buttons under them. Differences are
 * shown neutrally: staff decide what they mean, so nothing here suggests a winner.
 */
export function GameCompare({ m, game, canEdit }: { m: Matchup; game: number; canEdit: boolean }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const g = m.games[game]!;
  useNow(47, g.halves.some((h) => Object.keys(h.timers).length > 0));
  const rows = compareGame(s.state.config, g, s.serverNow());
  // Before a killer side is set there are no pads to enter values on; the half panels ask for it.
  const missing = g.halves.every((h) => h.killer) && rows.some((r) => r.a.value === null || r.b.value === null);
  const name = (side: AB) => sideName(s.state, m, side, lang, side.toUpperCase());
  const toast = useToast();
  const { lines, confirmMismatch } = useHookCheck();
  const declare = (winner: GameWinner) => {
    // Hook stats that can't happen together are confirmed by staff, never silently accepted (the server checks too).
    const { ok, confirmed } = winner === null ? { ok: true, confirmed: false } : confirmMismatch(g, game, 'declare');
    if (!ok) return;
    return s.append([{ type: 'game.declareWinner', payload: { matchupId: m.id, game, winner, ...(confirmed ? { confirmInconsistent: true } : {}) } }]);
  };
  const checkStats = () => {
    const list = lines(g);
    if (list.length) toast.push('error', t('input.checkStatsBad', { game: game + 1, list: list.join(' / ') }));
    else toast.push('success', t('input.checkStatsOk', { game: game + 1 }));
  };
  const open = ([0, 1] as const).filter((h) => !g.halves[h].locked);
  const timerRunning = open.some((h) => Object.keys(g.halves[h].timers).length > 0);
  /** Offered once the set has a winner; staff decide, nothing locks by itself. */
  const lockBoth = async () => {
    if (!confirmMismatch(g, game, 'lock', open).ok) return;
    const ok = await s.append(open.map((half) => ({ type: 'half.setLock', payload: { ref: { matchupId: m.id, game, half }, locked: true } }) as const));
    if (ok) for (const half of open) resetCollapsed(halfKey(s.eventId, { matchupId: m.id, game, half }));
  };

  const teamHead = (side: AB) => (
    <th scope="col">
      <span className="team-chip" style={{ borderColor: sideColor(s.state, m, side, '#666') }}>
        {name(side)}
      </span>
    </th>
  );
  const cell = ({ def, diff, ...r }: ComparedMetric, side: AB) => {
    const { value, running, penalty } = r[side];
    return (
      <td>
        <div className="compare-cell mono">
          {value === null ? (
            <span className="compare-value muted">
              <span aria-hidden="true">–</span>
              <span className="sr-only">{t('input.notEntered')}</span>
            </span>
          ) : (
            <span className={`compare-value ${running ? 'running' : ''}`}>{formatMetric(def, value)}</span>
          )}
          {running && <span className="compare-note tag tag-live">{t('input.running')}</span>}
          {diff?.side === side && <span className="compare-note compare-diff">+{formatMetric(def, diff.amount)}</span>}
        </div>
        {penalty && <div className="penalty-note">{t('ov.penalty', { v: formatPenalty(penalty) })}</div>}
      </td>
    );
  };
  const winButton = (w: AB | 'draw') => (
    <button
      type="button"
      disabled={!canEdit}
      className={g.declaredWinner === w ? 'btn-win' : ''}
      aria-pressed={g.declaredWinner === w}
      onClick={() => declare(w)}
    >
      {w === 'draw' ? t('common.draw') : t('input.teamWins', { name: name(w) })}
    </button>
  );

  return (
    <div className="compare">
      <table aria-label={t('input.compare', { n: game + 1 })}>
        <thead>
          <tr>
            {teamHead('a')}
            <td />
            {teamHead('b')}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.def.id}>
              {cell(r, 'a')}
              <th scope="row">{text(r.def.label, lang)}</th>
              {cell(r, 'b')}
            </tr>
          ))}
        </tbody>
      </table>
      {missing && <p className="hint compare-hint">{t('input.compareMissing')}</p>}
      {s.state.config.mode === '1v4' && (
        <div className="compare-check">
          <button type="button" className="btn-sm btn-ghost" onClick={checkStats}>
            {t('input.checkStats')}
          </button>
        </div>
      )}
      <div className="compare-actions" role="group" aria-label={t('input.declareGame')}>
        {winButton('a')}
        {winButton('draw')}
        {winButton('b')}
        <button type="button" className="btn-sm btn-ghost compare-clear" disabled={!canEdit || g.declaredWinner === null} onClick={() => declare(null)}>
          {t('input.clearWinner')}
        </button>
      </div>
      {canEdit && g.declaredWinner && open.length > 0 && (
        <div className="notice lock-offer">
          <span>{t('input.lockBothPrompt')}</span>
          <button type="button" className="btn-sm" disabled={timerRunning} onClick={() => void lockBoth()}>
            {t('input.lockBoth')}
          </button>
          {timerRunning && <span className="hint">{t('input.lockNeedsStop')}</span>}
        </div>
      )}
    </div>
  );
}
