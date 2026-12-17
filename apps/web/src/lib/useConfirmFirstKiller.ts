import { ruleFirstKiller, type AB, type Game, type Matchup } from '@dto/core';
import { useI18n } from '../i18n';
import { useSideLabel } from './useSideLabel';
import { useStream } from './streamContext';

/** Ask before putting a side on killer first against the event's picker rule. True = go ahead. */
export function useConfirmFirstKiller(m: Matchup): (g: Game, first: AB) => boolean {
  const { t } = useI18n();
  const { config } = useStream().state;
  const label = useSideLabel(m);
  return (g, first) => {
    const rule = ruleFirstKiller(config, g);
    if (!rule || rule === first) return true;
    return confirm(t('input.confirmAgainstRule', { picker: label(rule), first: label(first) }));
  };
}
