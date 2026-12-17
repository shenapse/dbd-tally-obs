import { matchupContext, retargetedMatchups, type AB, type Matchup, type TournamentState } from '@dto/core';
import { useI18n } from '../i18n';
import { shortMatchupLabel, sideName } from './format';
import { useStream } from './streamContext';

/** Ask before a change that swaps teams in matchups that already have data. True = go ahead. */
export function useConfirmRetarget(): (after: TournamentState) => boolean {
  const { t, lang } = useI18n();
  const { state } = useStream();
  return (after) => {
    const hit = retargetedMatchups(state, after);
    if (!hit.length) return true;
    const name = (m: Matchup, side: AB) => sideName(state, m, side, lang, t('common.tbd'));
    const list = hit
      .map((m) => `- ${matchupContext(state, m, lang)} · ${shortMatchupLabel(state, m, lang)}: ${name(m, 'a')} ${t('matchups.vs')} ${name(m, 'b')}`)
      .join('\n');
    return confirm(t('input.confirmRetarget', { list }));
  };
}
