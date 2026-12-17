import { breaksPickerRule, hasGameData, ruleFirstKiller, type AB, type EventInput, type Matchup } from '@dto/core';
import { useI18n } from '../i18n';
import { useStream } from '../lib/streamContext';
import { useConfirmFirstKiller } from '../lib/useConfirmFirstKiller';
import { useSideLabel } from '../lib/useSideLabel';
import { Field } from './common';

/**
 * Which team plays killer in the first half of a game, planned before the match. This is the same
 * value as the killer side in the input console, where it is changed once stats are entered.
 */
export function FirstKiller({ m, game }: { m: Matchup; game: number }) {
  const { t } = useI18n();
  const s = useStream();
  const label = useSideLabel(m);
  const confirmFirst = useConfirmFirstKiller(m);
  const g = m.games[game];
  if (!g) return null;
  const set = (first: AB | null) => {
    if (first && !confirmFirst(g, first)) return;
    const event = (half: 0 | 1): EventInput => ({ type: 'half.setKiller', payload: { ref: { matchupId: m.id, game, half }, killer: first } });
    // The second half follows a chosen side, but clearing has to name both.
    void s.append(first ? [event(0)] : [event(0), event(1)]);
  };
  return (
    <Field label={t('matchups.firstKiller')}>
      <select value={g.halves[0].killer ?? ''} disabled={hasGameData(g)} onChange={(e) => set((e.target.value || null) as AB | null)}>
        <option value="" disabled={ruleFirstKiller(s.state.config, g) !== null}>
          {t('common.none')}
        </option>
        <option value="a">{label('a')}</option>
        <option value="b">{label('b')}</option>
      </select>
    </Field>
  );
}

/** Shown while the killer sides are the other way round than the event rule says. */
export function PickerRuleNotice({ m, game }: { m: Matchup; game: number }) {
  const { t } = useI18n();
  const { config } = useStream().state;
  const label = useSideLabel(m);
  const g = m.games[game];
  if (!g?.pickedBy || !breaksPickerRule(config, g)) return null;
  return <p className="notice warn">{t('input.againstRule', { picker: label(g.pickedBy) })}</p>;
}
