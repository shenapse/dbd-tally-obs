import { useEffect, useState } from 'react';
import { creditedSide, currentGameHalf, matchupContext, metricsFor, type EventInput, type GameWinner, type Matchup } from '@dto/core';
import { useI18n } from '../../i18n';
import { sideColor, sideName } from '../../lib/format';
import { useStream } from '../../lib/streamContext';
import { SeriesScore } from '../../components/MatchupBits';
import { onTabListKeyDown } from '../../components/common';
import { MatchupTextsPanel } from '../../components/Texts';
import { HalfPanel } from './HalfPanel';
import { History } from './History';
import { ClaimBadge, ClaimControls, type Claims } from './InputConsole';
import { setLiveEvent, withLive } from './live';

export function MatchupInput({ m, claims }: { m: Matchup; claims: Claims }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const [game, setGame] = useState(() => currentGameHalf(m).game);
  const [activeHalf, setActiveHalf] = useState<0 | 1>(() => currentGameHalf(m).half);
  const now = currentGameHalf(m);
  const canEdit = claims.holds(m.id);
  const g = m.games[Math.min(game, m.games.length - 1)];
  const gi = Math.min(game, m.games.length - 1);

  // Keyboard shortcuts: digit n → + on the nth pad of the active half, Shift+digit → −; time pads toggle.
  useEffect(() => {
    if (!canEdit || !g) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const n = /^Digit([1-9])$/.exec(e.code)?.[1];
      if (!n) return;
      const half = g.halves[activeHalf];
      const pads = (['a', 'b'] as const).flatMap((side) => metricsFor(s.state.config).filter((d) => creditedSide(half, d) === side));
      const def = pads[Number(n) - 1];
      if (!def) return;
      e.preventDefault();
      const ref = { matchupId: m.id, game: gi, half: activeHalf };
      if (def.kind === 'time') {
        const running = half.timers[def.id] !== undefined;
        const ev: EventInput = { type: running ? 'timer.stop' : 'timer.start', payload: { ref, metric: def.id } };
        void s.append(running ? [ev] : withLive(s.state, ref, [ev]));
      } else {
        const delta = e.shiftKey ? -1 : 1;
        const cur = half.values[def.id] ?? 0;
        if (cur + delta < def.min || cur + delta > def.max) return;
        const ev: EventInput = { type: 'metric.inc', payload: { ref, metric: def.id, delta } };
        void s.append(delta > 0 ? withLive(s.state, ref, [ev]) : [ev]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canEdit, g, gi, activeHalf, m.id, s]);

  const declareGame = (winner: GameWinner) => s.append([{ type: 'game.declareWinner', payload: { matchupId: m.id, game: gi, winner } }]);

  return (
    <div className="stack">
      <section className="card match-head">
        <div className="muted">{matchupContext(s.state, m, lang)} · BO{m.bestOf}</div>
        <div className="match-title">
          <span className="team-chip" style={{ borderColor: sideColor(s.state, m, 'a', '#666') }}>
            {sideName(s.state, m, 'a', lang, t('common.tbd'))}
          </span>
          <SeriesScore m={m} />
          <span className="team-chip" style={{ borderColor: sideColor(s.state, m, 'b', '#666') }}>
            {sideName(s.state, m, 'b', lang, t('common.tbd'))}
          </span>
        </div>
        <div className="row">
          <ClaimBadge matchupId={m.id} claims={claims} />
          <ClaimControls matchupId={m.id} claims={claims} />
        </div>
        <div className="row wrap live-line">
          {now.marked ? (
            <>
              <span className="tag tag-live-static">● {t('live.current', { game: now.game + 1, half: now.half + 1 })}</span>
              <button type="button" className="btn-sm btn-ghost" disabled={!canEdit} onClick={() => s.append([setLiveEvent(m.id, null)])}>
                {t('live.clear')}
              </button>
            </>
          ) : (
            <span className="muted small">{t('live.auto', { game: now.game + 1, half: now.half + 1 })}</span>
          )}
        </div>
        {canEdit && <p className="hint">{t('live.hint')}</p>}
        {!canEdit && <p className="notice warn">{t('input.readOnly')}</p>}
      </section>

      <nav className="tabs" role="tablist" aria-label={t('a11y.games')} onKeyDown={onTabListKeyDown}>
        {m.games.map((gm, i) => (
          <button
            key={i}
            type="button"
            role="tab"
            aria-selected={i === gi}
            tabIndex={i === gi ? 0 : -1}
            className={i === gi ? 'on' : ''}
            onClick={() => setGame(i)}
          >
            {now.marked && now.game === i && <span className="live-dot" title={t('live.onAir')} aria-label={t('live.onAir')} role="img" />}
            {t('input.game', { n: i + 1 })}
            {gm.declaredWinner && (
              <span className="tab-win">
                {gm.declaredWinner === 'draw' ? t('common.draw') : sideName(s.state, m, gm.declaredWinner, lang, gm.declaredWinner.toUpperCase())}
              </span>
            )}
          </button>
        ))}
      </nav>

      {g && (
        <>
          <section className="card row wrap game-bar">
            <MapField m={m} game={gi} value={g.map} disabled={!canEdit} />
            <div className="field">
              <span>{t('input.declareGame')}</span>
              <div className="row tight">
                {(['a', 'b', 'draw'] as const).map((w) => (
                  <button
                    key={w}
                    type="button"
                    disabled={!canEdit}
                    className={g.declaredWinner === w ? 'btn-win' : ''}
                    aria-pressed={g.declaredWinner === w}
                    onClick={() => declareGame(w)}
                  >
                    {w === 'draw' ? t('common.draw') : sideName(s.state, m, w, lang, w.toUpperCase())}
                  </button>
                ))}
                <button type="button" className="btn-ghost" disabled={!canEdit || g.declaredWinner === null} onClick={() => declareGame(null)}>
                  {t('input.clearWinner')}
                </button>
              </div>
            </div>
          </section>
          <div className="halves">
            {([0, 1] as const).map((h) => (
              <HalfPanel key={`${gi}-${h}`} m={m} game={gi} half={h} canEdit={canEdit} active={activeHalf === h} onFocus={() => setActiveHalf(h)} />
            ))}
          </div>
          {canEdit && <p className="hint">{t('input.shortcuts')}</p>}
        </>
      )}

      <MatchupTextsPanel matchupId={m.id} canEditNotes={canEdit || claims.isOp} />

      <History m={m} canUndo={canEdit || claims.isOp} actorLabel={claims.actorLabel} />
    </div>
  );
}

function MapField({ m, game, value, disabled }: { m: Matchup; game: number; value: string; disabled: boolean }) {
  const { t } = useI18n();
  const s = useStream();
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => {
    if (v.trim() !== value) void s.append([{ type: 'game.setMap', payload: { matchupId: m.id, game, map: v.trim() } }]);
  };
  return (
    <label className="field grow">
      <span>{t('input.map')}</span>
      <input
        value={v}
        maxLength={80}
        disabled={disabled}
        onChange={(e) => setV(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
      />
    </label>
  );
}
