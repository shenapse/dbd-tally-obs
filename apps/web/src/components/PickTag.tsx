// Where a pre-selected set/half came from: staff see whether the tool suggested it or they chose it,
// and are offered (never switched to) a newer suggestion.
import type { GameHalfReason } from '@dto/core';
import { useI18n } from '../i18n';

/** A suggestion's reason, or 'chosen' once staff changed it. */
export type PickSource = GameHalfReason | 'chosen';

export function PickTag({ source }: { source: PickSource }) {
  const { t } = useI18n();
  const cls = source === 'chosen' ? 'tag' : source === 'onAir' ? 'tag tag-live-static' : 'tag tag-suggest';
  return (
    <span className={cls} title={source === 'onAir' ? t('pick.onAirHint') : undefined}>
      {t(`pick.${source}`)}
    </span>
  );
}

/** "Set 2 · 1st half", "Set 2", or "Whole matchup". */
export function useGameHalfLabel() {
  const { t } = useI18n();
  return (game: number | null, half: 0 | 1 | null) =>
    game === null ? t('texts.wholeMatchup') : half === null ? t('input.game', { n: game + 1 }) : t('pick.gameHalf', { game: game + 1, half: half + 1 });
}

/** "Now suggested: Set 3 · 1st half [Use it]", shown when a stale suggestion no longer matches. */
export function PickNow({ game, half, onUse, disabled }: { game: number | null; half: 0 | 1 | null; onUse: () => void; disabled?: boolean }) {
  const { t } = useI18n();
  const label = useGameHalfLabel();
  return (
    <span className="pick-now small" role="status">
      {t('pick.now', { where: label(game, half) })}{' '}
      <button type="button" className="btn-sm" onClick={onUse} disabled={disabled}>
        {t('pick.use')}
      </button>
    </span>
  );
}
