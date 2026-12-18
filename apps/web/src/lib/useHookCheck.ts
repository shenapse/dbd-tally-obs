import { gameHookIssues, type Game, type HookStatsIssue } from '@dto/core';
import { useI18n } from '../i18n';
import { useStream } from './streamContext';

/** "2" or "2–4": the fresh hooks a half's hook stages allow. */
export const freshRange = (i: HookStatsIssue): string => (i.minFresh === i.maxFresh ? `${i.minFresh}` : `${i.minFresh}–${i.maxFresh}`);

/**
 * Hook stats cross-check of a set for the input console (issue #7). Counting is never checked; staff
 * see a warning on the half, confirm before locking it or declaring the set winner, and can check a
 * set on demand.
 */
export function useHookCheck() {
  const { t } = useI18n();
  const { config } = useStream().state;
  /** Halves of `g` (all, or only `halves`) whose hook stats don't add up, one line each. */
  const lines = (g: Game, halves: readonly (0 | 1)[] = [0, 1]) =>
    gameHookIssues(config, g)
      .filter((x) => halves.includes(x.half))
      .map(({ half, issue }) =>
        t('input.hookMismatchLine', { half: t('input.half', { n: half + 1 }), stages: issue.hookStages, fresh: issue.freshHooks, range: freshRange(issue) }),
      );
  /** Ask before declaring a winner or locking halves with mismatched stats. True = go ahead, and whether staff confirmed a mismatch. */
  const confirmMismatch = (g: Game, game: number, action: 'declare' | 'lock', halves?: readonly (0 | 1)[]): { ok: boolean; confirmed: boolean } => {
    const list = lines(g, halves);
    if (!list.length) return { ok: true, confirmed: false };
    const key = action === 'declare' ? 'input.confirmDeclareMismatch' : 'input.confirmLockMismatch';
    const ok = confirm(t(key, { game: game + 1, list: list.join('\n') }));
    return { ok, confirmed: ok };
  };
  return { lines, confirmMismatch };
}
