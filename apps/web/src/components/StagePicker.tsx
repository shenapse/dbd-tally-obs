import { useEffect } from 'react';
import { sortedStages, text, type Stage, type StageKind, type TournamentState } from '@dto/core';
import { useI18n } from '../i18n';

/** Select a stage, optionally restricted to some kinds. Auto-selects the first match. */
export function StagePicker({
  state,
  kinds,
  value,
  onChange,
  allowAll,
}: {
  state: TournamentState;
  kinds?: StageKind[];
  value: string;
  onChange: (id: string) => void;
  allowAll?: boolean;
}) {
  const { t, lang } = useI18n();
  const stages = stagesOf(state, kinds);
  useEffect(() => {
    if (!allowAll && stages.length && !stages.some((s) => s.id === value)) onChange(stages[0]!.id);
  }, [allowAll, stages, value, onChange]);
  return (
    <label className="field">
      <span>{t('common.stage')}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {allowAll && <option value="">{t('common.all')}</option>}
        {stages.map((s) => (
          <option key={s.id} value={s.id}>
            {text(s.label, lang)} ({t(`stages.kind.${s.kind}`)})
          </option>
        ))}
      </select>
    </label>
  );
}

export function stagesOf(state: TournamentState, kinds?: StageKind[]): Stage[] {
  return sortedStages(state).filter((s) => !kinds || kinds.includes(s.kind));
}
