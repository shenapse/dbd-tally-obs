import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  adjustedValue,
  creditedSide,
  formatPenalty,
  HOOK_METRIC_ID,
  isPenaltyAmount,
  metricById,
  PENALTY_MAX,
  penaltyAmount,
  round2,
  text,
  type Half,
  type HalfRef,
  type Matchup,
  type Side,
} from '@dto/core';
import { useI18n } from '../../i18n';
import { formatMetric, sideName } from '../../lib/format';
import { useStream } from '../../lib/streamContext';

const effect = (side: Side, v: number) => formatPenalty(side === 'killer' ? { minus: v, plus: 0 } : { minus: 0, plus: v });

/**
 * Hook stage penalties of one half. They are rare and must never be hit while tapping counters, so they are
 * shown as text in a row of their own, behind a "Change" button. Changes are a draft until saved, and both sides
 * are saved in one entry. A ruling can come before or after the half is played, so saving never moves the
 * on-air marker.
 */
export function PenaltyEditor({ m, half, halfRef, canEdit }: { m: Matchup; half: Half; halfRef: HalfRef; canEdit: boolean }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const [editing, setEditing] = useState(false);
  /** Only what was entered here, as typed, so that changes other staff save meanwhile are not reverted. */
  const [draft, setDraft] = useState<Partial<Record<Side, string>>>({});
  const [saving, setSaving] = useState(false);
  const changeRef = useRef<HTMLButtonElement>(null);
  const [refocus, setRefocus] = useState(false);

  // The focused button goes away with the form; hand focus back to "Change".
  useEffect(() => {
    if (!refocus) return;
    changeRef.current?.focus();
    setRefocus(false);
  }, [refocus]);

  const { config } = s.state;
  const def = metricById(config, HOOK_METRIC_ID);
  if (!def || !half.killer) return null;
  const { unit } = config.hookPenalty;
  const rows = (['a', 'b'] as const).map((ab) => ({
    side: (half.killer === ab ? 'killer' : 'survivor') as Side,
    team: sideName(s.state, m, ab, lang, ab.toUpperCase()),
  }));
  const groupLabel = t('input.changePenaltyOf', { n: halfRef.half + 1 });

  if (!canEdit || !editing) {
    const given = rows.filter((r) => penaltyAmount(half, r.side) > 0);
    return (
      <div className="penalty-row">
        <span className="penalty-title">{t('input.penalty')}</span>
        {given.length === 0 && <span className="muted">{t('input.penaltyNone')}</span>}
        {given.map((r) => (
          <span key={r.side}>
            {r.team} <span className="muted small">({t(`side.${r.side}`)})</span>{' '}
            <strong>{t('input.penaltyEffect', { v: effect(r.side, penaltyAmount(half, r.side)) })}</strong>
          </span>
        ))}
        {canEdit && (
          <button ref={changeRef} type="button" className="btn-sm penalty-change" aria-label={groupLabel} onClick={() => setEditing(true)}>
            {t('input.changePicks')}
          </button>
        )}
      </div>
    );
  }

  /** The amount in the form; null = not a valid amount. */
  const amount = (side: Side): number | null => {
    const typed = draft[side];
    if (typed === undefined) return penaltyAmount(half, side);
    return typed.trim() && isPenaltyAmount(Number(typed)) ? Number(typed) : null;
  };
  const next = { killer: amount('killer'), survivor: amount('survivor') };
  const valid = next.killer !== null && next.survivor !== null;
  const change: Partial<Record<Side, number>> = {};
  for (const { side } of rows) {
    const v = next[side];
    if (v !== null && v !== penaltyAmount(half, side)) change[side] = v;
  }
  const dirty = Object.keys(change).length > 0;
  const before = formatMetric(def, adjustedValue(config, half, def));
  const after = formatMetric(def, adjustedValue(config, { ...half, penalties: { ...half.penalties, ...change } }, def));
  const killerTeam = sideName(s.state, m, creditedSide(half, def)!, lang);

  const close = () => {
    setDraft({});
    setEditing(false);
    setRefocus(true);
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || !dirty || saving) return;
    setSaving(true);
    const ok = await s.append([{ type: 'half.setPenalty', payload: { ref: halfRef, ...change } }]);
    setSaving(false);
    if (ok) close();
  };

  // Keys pressed in the form must not reach the counter shortcuts (digits) of the console.
  return (
    <form className="penalty-row penalty-form" aria-label={groupLabel} noValidate onSubmit={save} onKeyDown={(e) => e.stopPropagation()}>
      <span className="penalty-title">{t('input.penalty')}</span>
      {rows.map(({ side, team }, i) => {
        const v = next[side];
        const label = `${t('input.penalty')} (${team})`;
        const step = (to: number) => setDraft((d) => ({ ...d, [side]: String(Math.min(PENALTY_MAX, Math.max(0, round2(to)))) }));
        return (
          <div key={side} className="penalty-side">
            <span className="penalty-team">
              {team} <span className={`role role-${side}`}>{t(`side.${side}`)}</span>
            </span>
            <div className="penalty-stepper">
              <button type="button" disabled={saving || !v} aria-label={`${label} −${unit}`} onClick={() => step((v ?? 0) - unit)}>
                −
              </button>
              <input
                value={draft[side] ?? String(penaltyAmount(half, side))}
                disabled={saving}
                inputMode="decimal"
                className="mono"
                aria-label={label}
                aria-invalid={v === null}
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => setDraft((d) => ({ ...d, [side]: e.target.value }))}
              />
              {/* Focus starts on a button, not the field: on touch screens that would open the keyboard. */}
              <button
                type="button"
                autoFocus={i === 0}
                disabled={saving || v === null || v >= PENALTY_MAX}
                aria-label={`${label} +${unit}`}
                onClick={() => step((v ?? 0) + unit)}
              >
                +
              </button>
            </div>
            <span className="muted small">{v ? t('input.penaltyEffect', { v: effect(side, v) }) : t('input.penaltyEach', { v: effect(side, unit) })}</span>
          </div>
        );
      })}
      <div className="penalty-foot">
        <span role="status">
          {valid ? (
            <>
              <span className="muted">
                {text(def.label, lang)} ({killerTeam})
              </span>{' '}
              {dirty && `${before} → `}
              <strong>{after}</strong>
            </>
          ) : (
            t('input.penaltyBad', { max: PENALTY_MAX, unit })
          )}
        </span>
        <span className="row">
          <button type="button" className="btn-ghost" disabled={saving} onClick={close}>
            {t('common.cancel')}
          </button>
          <button className="btn-primary" disabled={!valid || !dirty || saving}>
            {t('common.save')}
          </button>
        </span>
      </div>
    </form>
  );
}
