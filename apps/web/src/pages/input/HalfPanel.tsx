import { useId, useState, type FormEvent } from 'react';
import {
  adjustedValue,
  configForMatchup,
  creditedSide,
  formatMs,
  formatPenalty,
  halfStatsIssues,
  hookPenalty,
  isTimerRunning,
  metricsFor,
  metricValue,
  otherSide,
  parseMs,
  penaltiesOn,
  ruleFirstKiller,
  text,
  type AB,
  type Half,
  type HalfRef,
  type Matchup,
  type MetricDef,
} from '@dto/core';
import { useI18n } from '../../i18n';
import { formatMetric, sideColor, sideName } from '../../lib/format';
import { halfKey, isCollapsed, resetCollapsed, setCollapsed, useCollapseChoices } from '../../lib/halfCollapse';
import { useNow, useStream } from '../../lib/streamContext';
import { useToast } from '../../lib/toast';
import { useConfirmFirstKiller } from '../../lib/useConfirmFirstKiller';
import { useStatsCheck } from '../../lib/useStatsCheck';
import { setLiveEvent, withLive } from './live';
import { PenaltyEditor } from './PenaltyEditor';

interface Props {
  m: Matchup;
  game: number;
  half: 0 | 1;
  canEdit: boolean;
  active: boolean;
  onFocus: () => void;
}

export function HalfPanel({ m, game, half, canEdit, active, onFocus }: Props) {
  const { t, lang } = useI18n();
  const s = useStream();
  const g = m.games[game]!;
  const h = g.halves[half];
  const confirmFirst = useConfirmFirstKiller(m);
  const ref: HalfRef = { matchupId: m.id, game, half };
  const config = configForMatchup(s.state, m);
  const metrics = metricsFor(config);
  const uid = useId();
  useCollapseChoices();
  const key = halfKey(s.eventId, ref);
  const locked = !!h.locked;
  const collapsed = isCollapsed(key, locked);
  /** Choosing a side also sets the other half's side, so a lock on either half blocks it. */
  const otherLocked = !!g.halves[half === 0 ? 1 : 0].locked;
  const editable = canEdit && !locked;
  const timerRunning = Object.keys(h.timers).length > 0;
  const { issueText, confirmLock } = useStatsCheck(m);
  /** Counting is never refused, so mid-count (stage pressed before the fresh hook) this shows for a moment. */
  const issues = halfStatsIssues(config, h, locked || g.declaredWinner !== null);
  const toggleLock = async () => {
    if (locked && !confirm(t('input.confirmUnlock', { game: game + 1, n: half + 1 }))) return;
    if (!locked && !confirmLock(g, game, [half])) return;
    // A locked half folds away and an unlocked one opens, unless staff choose otherwise afterwards.
    if (await s.append([{ type: 'half.setLock', payload: { ref, locked: !locked } }])) resetCollapsed(key);
  };
  const chooseKiller = (side: AB) => {
    // Clicking the chosen side clears it, except under the picker rule: there it was filled in, not clicked.
    if (h.killer === side && ruleFirstKiller(config, g)) return;
    const killer = h.killer === side ? null : side;
    if (killer && !confirmFirst(g, half === 0 ? killer : otherSide(killer))) return;
    const ev = { type: 'half.setKiller', payload: { ref, killer } } as const;
    void s.append(killer ? withLive(s.state, ref, [ev]) : [ev]);
  };
  const isLive = !!m.live && m.live.game === game && m.live.half === half;
  const toggleLive = () => s.append([setLiveEvent(m.id, isLive ? null : { game, half })]);

  return (
    <section
      className={`card half ${active ? 'half-active' : ''} ${isLive ? 'half-live' : ''} ${locked ? 'half-locked' : ''} ${collapsed ? 'half-collapsed' : ''}`}
      aria-labelledby={`${uid}-head`}
      onPointerDown={onFocus}
      onFocusCapture={onFocus}
    >
      <div className="row between wrap half-head">
        <div className="row">
          <h3 id={`${uid}-head`}>
            <button
              type="button"
              className="disclosure"
              aria-expanded={!collapsed}
              aria-controls={`${uid}-body`}
              title={t(collapsed ? 'input.expandHalf' : 'input.collapseHalf', { n: half + 1 })}
              onClick={() => setCollapsed(key, !collapsed)}
            >
              <span className="chev" aria-hidden="true" />
              {t('input.half', { n: half + 1 })}
            </button>
          </h3>
          <span role="status">{locked && <span className="tag tag-lock">{t('input.locked')}</span>}</span>
          <button
            type="button"
            className={`btn-sm live-toggle ${isLive ? 'on' : ''}`}
            disabled={!canEdit}
            aria-pressed={isLive}
            title={isLive ? t('live.clear') : t('live.mark')}
            onClick={toggleLive}
          >
            {isLive ? `● ${t('live.onAir')}` : t('live.mark')}
          </button>
        </div>
        <div className="row">
          {!collapsed && (
            <div className="field">
              <span>{t('input.killerSide')}</span>
              <div className="seg">
                {(['a', 'b'] as const).map((side) => (
                  <button
                    key={side}
                    type="button"
                    disabled={!editable || otherLocked}
                    className={h.killer === side ? 'on' : ''}
                    aria-pressed={h.killer === side}
                    onClick={() => chooseKiller(side)}
                  >
                    {sideName(s.state, m, side, lang, side.toUpperCase())}
                  </button>
                ))}
              </div>
            </div>
          )}
          <button
            type="button"
            className={`btn-sm lock-toggle ${locked ? 'on' : ''}`}
            disabled={!canEdit || (!locked && timerRunning)}
            title={!locked && timerRunning ? t('input.lockNeedsStop') : undefined}
            aria-label={t(locked ? 'input.unlockHalf' : 'input.lockHalf', { n: half + 1 })}
            onClick={() => void toggleLock()}
          >
            {locked ? t('input.unlock') : t('input.lock')}
          </button>
        </div>
      </div>
      {collapsed && <HalfSummary m={m} game={game} half={half} />}
      <div role="status">
        {issues.length > 0 && (
          <div className="notice warn stats-mismatch">
            {issues.map((x) => (
              <p key={x.rule}>{issueText(x)}</p>
            ))}
          </div>
        )}
      </div>
      <div id={`${uid}-body`} className="half-body" hidden={collapsed}>
        {locked && <p className="hint lock-hint">{t('input.lockedHint')}</p>}
        {!h.killer ? (
          <p className="hint">{t('input.pickKiller')}</p>
        ) : (
          <div className="pad-groups">
            {(['a', 'b'] as const).map((side) => {
              const defs = metrics.filter((d) => creditedSide(h, d) === side);
              const role = h.killer === side ? 'killer' : 'survivor';
              return (
                <div key={side} className="pad-group" style={{ borderTopColor: sideColor(s.state, m, side, '#666') }}>
                  <div className="pad-group-head">
                    <strong>{sideName(s.state, m, side, lang, side.toUpperCase())}</strong>
                    <span className={`role role-${role}`}>{t(`side.${role}`)}</span>
                  </div>
                  {defs.map((d) =>
                    d.kind === 'time' ? (
                      <TimePad key={d.id} def={d} half={h} halfRef={ref} canEdit={editable} canStop={canEdit} label={text(d.label, lang)} team={sideName(s.state, m, side, lang, side.toUpperCase())} />
                    ) : (
                      <CountPad key={d.id} def={d} half={h} halfRef={ref} canEdit={editable} label={text(d.label, lang)} team={sideName(s.state, m, side, lang, side.toUpperCase())} />
                    ),
                  )}
                </div>
              );
            })}
          </div>
        )}
        {/* Remounted when the sides change: an unsaved penalty must not end up on the other team. Also when locked, so a draft doesn't outlive the lock. */}
        {h.killer && penaltiesOn(config) && <PenaltyEditor key={`${h.killer}-${locked}`} m={m} half={h} halfRef={ref} canEdit={editable} />}
      </div>
    </section>
  );
}

/** One line of what a collapsed half holds: its killer side and every stat (hook stages with penalties applied). The set's killer and map are shown above, for both halves. */
function HalfSummary({ m, game, half }: { m: Matchup; game: number; half: 0 | 1 }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const g = m.games[game]!;
  const h = g.halves[half];
  const running = Object.keys(h.timers).length > 0;
  useNow(47, running);
  const config = configForMatchup(s.state, m);
  const stats = metricsFor(config).map((d) => {
    const v = d.kind === 'time' ? metricValue(h, d, s.serverNow()) : adjustedValue(config, h, d);
    const p = hookPenalty(config, h, d);
    return { id: d.id, label: text(d.label, lang), value: `${formatMetric(d, v)}${p ? ` (${formatPenalty(p)})` : ''}` };
  });
  return (
    <p className="half-summary">
      {h.killer ? (
        <span>
          <span className="role role-killer">{t('side.killer')}</span> <strong>{sideName(s.state, m, h.killer, lang, h.killer.toUpperCase())}</strong>
        </span>
      ) : (
        <span className="muted">{t('input.noKillerYet')}</span>
      )}
      {h.killer &&
        stats.map((x) => (
          <span key={x.id}>
            <span className="muted">{x.label}</span> <strong className="mono">{x.value}</strong>
          </span>
        ))}
    </p>
  );
}

interface PadProps {
  def: MetricDef;
  half: Half;
  halfRef: HalfRef;
  canEdit: boolean;
  /** A running timer can be stopped even in a locked half (TimePad only). */
  canStop?: boolean;
  label: string;
  /** Team credited with this pad (accessible names only). */
  team: string;
}

function CountPad({ def, half, halfRef, canEdit, label, team }: PadProps) {
  const { t } = useI18n();
  const s = useStream();
  const v = half.values[def.id] ?? 0;
  const config = configForMatchup(s.state, s.state.matchups[halfRef.matchupId]);
  const penalty = hookPenalty(config, half, def);
  const inc = (delta: number) => {
    const ev = { type: 'metric.inc', payload: { ref: halfRef, metric: def.id, delta } } as const;
    return s.append(delta > 0 ? withLive(s.state, halfRef, [ev]) : [ev]);
  };
  return (
    <div className="pad">
      <div className="pad-label">
        {label} <span className="muted small">/ {def.max}</span>
      </div>
      <div className="pad-row">
        <button type="button" className="pad-btn minus" disabled={!canEdit || v <= def.min} onClick={() => inc(-1)} aria-label={`${label} (${team}) −1`}>
          −
        </button>
        <div className="pad-value mono" role="status" aria-live="polite">
          <span className="sr-only">{`${label} (${team}): `}</span>
          {v}
        </div>
        <button type="button" className="pad-btn plus" disabled={!canEdit || v >= def.max} onClick={() => inc(1)} aria-label={`${label} (${team}) +1`}>
          +
        </button>
      </div>
      {penalty && (
        <div className="pad-note">{t('input.adjusted', { v: formatMetric(def, adjustedValue(config, half, def)), p: formatPenalty(penalty) })}</div>
      )}
      <SetField
        label={`${label} (${team})`}
        canEdit={canEdit}
        placeholder={String(v)}
        parse={(x) => {
          const n = Number(x);
          return Number.isInteger(n) && n >= def.min && n <= def.max ? n : null;
        }}
        onSet={(value) => s.append([{ type: 'metric.set', payload: { ref: halfRef, metric: def.id, value } }])}
        inputMode="numeric"
      />
    </div>
  );
}

function TimePad({ def, half, halfRef, canEdit, canStop = canEdit, label, team }: PadProps) {
  const { t } = useI18n();
  const s = useStream();
  const running = isTimerRunning(half, def.id);
  useNow(47, running);
  const v = metricValue(half, def, s.serverNow());
  const toggle = () =>
    running
      ? s.append([{ type: 'timer.stop', payload: { ref: halfRef, metric: def.id } }])
      : s.append(withLive(s.state, halfRef, [{ type: 'timer.start', payload: { ref: halfRef, metric: def.id } }]));
  return (
    <div className="pad">
      <div className="pad-label">
        {label} {running && <span className="tag tag-live">{t('input.running')}</span>}
      </div>
      <div className="pad-row">
        <div className={`pad-value mono time ${running ? 'running' : ''}`}>{formatMs(v)}</div>
      </div>
      <button
        type="button"
        className={`pad-btn wide ${running ? 'stop' : 'start'}`}
        disabled={running ? !canStop : !canEdit}
        onClick={toggle}
        aria-label={`${label} (${team}): ${running ? t('input.stop') : t('input.start')}`}
      >
        {running ? t('input.stop') : t('input.start')}
      </button>
      <SetField
        label={`${label} (${team})`}
        canEdit={canEdit && !running}
        placeholder="m:ss.cc"
        parse={(x) => {
          const ms = parseMs(x);
          return ms !== null && ms >= def.min && ms <= def.max ? ms : null;
        }}
        onSet={(value) => s.append([{ type: 'metric.set', payload: { ref: halfRef, metric: def.id, value } }])}
        badMsg={t('input.badTime')}
      />
    </div>
  );
}

function SetField({
  label,
  canEdit,
  placeholder,
  parse,
  onSet,
  badMsg,
  inputMode,
}: {
  label: string;
  canEdit: boolean;
  placeholder: string;
  parse: (s: string) => number | null;
  onSet: (v: number) => Promise<unknown>;
  badMsg?: string;
  inputMode?: 'numeric';
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [v, setV] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const n = parse(v);
    if (n === null) {
      toast.push('error', badMsg ?? t('err.out_of_range'));
      return;
    }
    if (await onSet(n)) setV('');
  };
  return (
    <form className="set-field" onSubmit={submit}>
      <input
        value={v}
        disabled={!canEdit}
        placeholder={placeholder}
        inputMode={inputMode}
        aria-label={t('input.setValue', { label })}
        onChange={(e) => setV(e.target.value)}
      />
      <button className="btn-sm" disabled={!canEdit || !v.trim()} aria-label={`${t('input.set')}: ${label}`}>
        {t('input.set')}
      </button>
    </form>
  );
}
