import type { AB, Matchup } from '@dto/core';
import { useI18n } from '../i18n';
import { sideName } from './format';
import { useStream } from './streamContext';

/** Team name of a matchup side, or "Slot A" / "Slot B" while the team is not known. */
export function useSideLabel(m: Matchup): (side: AB) => string {
  const { t, lang } = useI18n();
  const { state } = useStream();
  return (side) => sideName(state, m, side, lang, t(side === 'a' ? 'matchups.slotA' : 'matchups.slotB'));
}
