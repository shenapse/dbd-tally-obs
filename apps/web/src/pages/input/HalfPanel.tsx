import { useState, type FormEvent } from 'react';
import {
  adjustedValue,
  creditedSide,
  formatMs,
  formatPenalty,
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
import { useNow, useStream } from '../../lib/streamContext';
import { useToast } from '../../lib/toast';
import { useConfirmFirstKiller } from '../../lib/useConfirmFirstKiller';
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
  const metrics = metricsFor(s.state.config);
  const chooseKiller = (side: AB) => {
    // Clicking the chosen side clears it, except under the picker rule: there it was filled in, not clicked.
    if (h.killer === side && ruleFirstKiller(s.state.config, g)) return;
    const killer = h.killer === side ? null : side;
    if (killer && !confirmFirst(g, half === 0 ? killer : otherSide(killer))) return;
    const ev = { type: 'half.setKiller', payload: { ref, killer } } as const;
    void s.append(killer ? withLive(s.state, ref, [ev]) : [ev]);
  };
  const isLive = !!m.live && m.live.game === game && m.live.half === half;
  const toggleLive = () => s.append([setLiveEvent(m.id, isLive ? null : { game, half })]);

  return (
    <section className={`card half ${active ? 'half-active' : ''} ${isLive ? 'half-live' : ''}`} onPointerDown={onFocus} onFocusCapture={onFocus}>
      <div className="row between">
        <div className="row">
          <h3>{t('input.half', { n: half + 1 })}</h3>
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
        <div className="field">
          <span>{t('input.killerSide')}</span>
          <div className="seg">
            {(['a', 'b'] as const).map((side) => (
              <button
                key={side}
                type="button"
                disabled={!canEdit}
                className={h.killer === side ? 'on' : ''}
                aria-pressed={h.killer === side}
                onClick={() => chooseKiller(side)}
              >
                {sideName(s.state, m, side, lang, side.toUpperCase())}
              </button>
            ))}
          </div>
        </div>
      </div>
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
                    <TimePad key={d.id} def={d} half={h} halfRef={ref} canEdit={canEdit} label={text(d.label, lang)} team={sideName(s.state, m, side, lang, side.toUpperCase())} />
                  ) : (
                    <CountPad key={d.id} def={d} half={h} halfRef={ref} canEdit={canEdit} label={text(d.label, lang)} team={sideName(s.state, m, side, lang, side.toUpperCase())} />
                  ),
                )}
              </div>
            );
          })}
        </div>
      )}
      {/* Remounted when the sides change: an unsaved penalty must not end up on the other team. */}
      {h.killer && penaltiesOn(s.state.config) && <PenaltyEditor key={h.killer} m={m} half={h} halfRef={ref} canEdit={canEdit} />}
    </section>
  );
}

interface PadProps {
  def: MetricDef;
  half: Half;
  halfRef: HalfRef;
  canEdit: boolean;
  label: string;
  /** Team credited with this pad (accessible names only). */
  team: string;
}

function CountPad({ def, half, halfRef, canEdit, label, team }: PadProps) {
  const { t } = useI18n();
  const s = useStream();
  const v = half.values[def.id] ?? 0;
  const penalty = hookPenalty(s.state.config, half, def);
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
        <div className="pad-note">{t('input.adjusted', { v: formatMetric(def, adjustedValue(s.state.config, half, def)), p: formatPenalty(penalty) })}</div>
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

function TimePad({ def, half, halfRef, canEdit, label, team }: PadProps) {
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
        disabled={!canEdit}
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
