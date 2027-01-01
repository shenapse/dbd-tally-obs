import { useEffect, useState } from 'react';
import { configForMatchup, creditedSide, currentGameHalf, isGameLocked, matchupContext, metricsFor, text, type EventInput, type Matchup } from '@dto/core';
import { useI18n } from '../../i18n';
import { sideColor, sideName } from '../../lib/format';
import { halfKey, isCollapsed } from '../../lib/halfCollapse';
import { ruleChips } from '../../lib/stageRules';
import { useStream } from '../../lib/streamContext';
import { useToast } from '../../lib/toast';
import { DeclareMatchupWinner, SeriesScore } from '../../components/MatchupBits';
import { onTabListKeyDown, panelId, tabId } from '../../components/common';
import { MatchupTextsPanel } from '../../components/Texts';
import { GameCompare } from './GameCompare';
import { GamePickEditor } from './GamePickEditor';
import { PickerRuleNotice } from '../../components/FirstKiller';
import { HalfPanel } from './HalfPanel';
import { History } from './History';
import { ClaimBadge, ClaimControls, type Claims } from './InputConsole';
import { setLiveEvent, withLive } from './live';

export function MatchupInput({ m, claims }: { m: Matchup; claims: Claims }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const toast = useToast();
  const [game, setGame] = useState(() => currentGameHalf(m).game);
  const [activeHalf, setActiveHalf] = useState<0 | 1>(() => currentGameHalf(m).half);
  const now = currentGameHalf(m);
  const canEdit = claims.holds(m.id);
  const g = m.games[Math.min(game, m.games.length - 1)];
  const gi = Math.min(game, m.games.length - 1);

  // Keyboard shortcuts: digit n → + on the nth metric in the active half, Shift+digit → −; time pads toggle.
  // Keys follow the metric order, not the pads on screen, so a metric keeps its key when the sides swap.
  useEffect(() => {
    if (!canEdit || !g) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const n = /^Digit([1-9])$/.exec(e.code)?.[1];
      if (!n) return;
      const half = g.halves[activeHalf];
      const ref = { matchupId: m.id, game: gi, half: activeHalf };
      // Shortcuts never touch what staff can't see or have locked; say why instead of doing nothing.
      if (half.locked || isCollapsed(halfKey(s.eventId, ref), !!half.locked)) {
        e.preventDefault();
        toast.push('info', t(half.locked ? 'input.shortcutLocked' : 'input.shortcutCollapsed', { n: activeHalf + 1 }));
        return;
      }
      const def = metricsFor(configForMatchup(s.state, m))[Number(n) - 1];
      // Without a killer side there are no pads to count on.
      if (!def || !creditedSide(half, def)) return;
      e.preventDefault();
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
  }, [canEdit, g, gi, activeHalf, m, s, t, toast]);

  const shortcutKeys = metricsFor(configForMatchup(s.state, m))
    .slice(0, 9)
    .map((d, i) => t('input.shortcutKey', { n: i + 1, label: text(d.label, lang) }))
    .join(t('input.shortcutSep'));

  const stageRules = s.state.config.mode === '1v4' ? ruleChips(s.state.config, s.state.stages[m.stageId]?.rules, lang) : [];

  return (
    <div className="stack">
      <section className="card match-head">
        <div className="muted">
          {matchupContext(s.state, m, lang)} · BO{m.bestOf}
          {stageRules.length > 0 && (
            <>
              {' '}
              <span className="tag tag-warn" title={stageRules.join('\n')}>
                {t('stages.rules.badge')}
                <span className="sr-only">: {stageRules.join(', ')}</span>
              </span>
            </>
          )}
        </div>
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

      <DeclareMatchupWinner m={m} disabled={!canEdit} />

      <div className="set-panel">
        <nav className="tabs set-tabs" role="tablist" aria-label={t('a11y.games')} onKeyDown={onTabListKeyDown}>
          {m.games.map((gm, i) => (
            <button
              key={i}
              id={tabId('set', String(i))}
              type="button"
              role="tab"
              aria-selected={i === gi}
              aria-controls={panelId('set')}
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
          <div className="set-body stack" role="tabpanel" id={panelId('set')} aria-labelledby={tabId('set', String(gi))}>
            <div className="row wrap set-head">
              <h2>{t('input.game', { n: gi + 1 })}</h2>
              {now.marked && now.game === gi && <span className="tag tag-live-static">● {t('live.onAir')}</span>}
              {g.declaredWinner && (
                <span className="tag tag-ok">
                  {t('input.declareGame')}: {g.declaredWinner === 'draw' ? t('common.draw') : sideName(s.state, m, g.declaredWinner, lang, g.declaredWinner.toUpperCase())}
                </span>
              )}
              {g.halves.some((h) => h.locked) && <span className="tag tag-lock">{t('input.halvesLocked', { n: g.halves.filter((h) => h.locked).length })}</span>}
            </div>
            <section className="card stack">
              <GamePickEditor key={`${gi}-${isGameLocked(g)}`} m={m} game={gi} canEdit={canEdit} />
              <GameCompare m={m} game={gi} canEdit={canEdit} />
            </section>
            <PickerRuleNotice m={m} game={gi} />
            <div className="halves">
              {([0, 1] as const).map((h) => (
                <HalfPanel key={`${gi}-${h}`} m={m} game={gi} half={h} canEdit={canEdit} active={activeHalf === h} onFocus={() => setActiveHalf(h)} />
              ))}
            </div>
            {canEdit && <p className="hint">{t('input.shortcuts', { keys: shortcutKeys })}</p>}
          </div>
        )}
      </div>

      <MatchupTextsPanel matchupId={m.id} canEditNotes={canEdit || claims.isOp} />

      <History m={m} canUndo={canEdit || claims.isOp} actorLabel={claims.actorLabel} />
    </div>
  );
}
