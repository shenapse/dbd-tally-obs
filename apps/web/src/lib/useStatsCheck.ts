import { configForMatchup, evaluateWinnerRule, gameStatsIssues, metricById, text, type AB, type Game, type Matchup, type StatsIssue, type WinnerRuleResult } from '@dto/core';
import { useI18n } from '../i18n';
import { formatMetric, sideName } from './format';
import { useStream } from './streamContext';

/** Confirm flags of `game.declareWinner`, set only for what staff were asked about. */
export interface DeclareFlags {
  confirmInconsistent?: true;
  confirmRuleMismatch?: true;
}

/**
 * Stats cross-check and winner rule of the sets of `m`, by the rules of its stage, for the input console. Counting is never checked; staff
 * see a warning on the half, confirm before locking it or declaring the set winner, and can check a
 * set on demand.
 */
export function useStatsCheck(m: Matchup) {
  const { t, lang } = useI18n();
  const { state } = useStream();
  const config = configForMatchup(state, m);

  const issueText = ({ rule, ...vars }: StatsIssue) => t(`stats.${rule}`, vars);
  /** Every broken rule in the halves of `g` (all, or only `halves`), one line each. */
  const lines = (g: Game, halves: readonly (0 | 1)[] = [0, 1]) =>
    gameStatsIssues(config, g)
      .filter((x) => halves.includes(x.half))
      .map(({ half, issue }) => t('stats.line', { half: t('input.half', { n: half + 1 }), issue: issueText(issue) }));

  const winnerName = (w: AB | 'draw') => (w === 'draw' ? t('common.draw') : sideName(state, m, w, lang, w.toUpperCase()));
  /** "Team A (Hook stages 9–7)": numbers of team A, then team B. */
  const ruleText = (r: WinnerRuleResult) => {
    if (r.winner === 'draw') return winnerName('draw');
    const def = metricById(config, r.decidingMetric);
    return t('rule.decidedBy', {
      name: winnerName(r.winner),
      metric: def ? text(def.label, lang) : r.decidingMetric,
      a: formatMetric(def, r.a),
      b: formatMetric(def, r.b),
    });
  };

  /** Ask before locking halves whose stats don't add up. True = go ahead. */
  const confirmLock = (g: Game, game: number, halves: readonly (0 | 1)[]): boolean => {
    const list = lines(g, halves);
    return !list.length || confirm([t('input.statsMismatch', { game: game + 1 }), ...list, '', t('input.lockAnyway')].join('\n'));
  };
  /** Ask once about everything that speaks against declaring `winner`. Null = staff cancelled. */
  const confirmDeclare = (game: number, winner: AB | 'draw'): DeclareFlags | null => {
    const g = m.games[game]!;
    const list = lines(g);
    const byRule = evaluateWinnerRule(config, g);
    const against = byRule && byRule.winner !== winner ? byRule : null;
    if (!list.length && !against) return {};
    const parts = [
      ...(list.length ? [[t('input.statsMismatch', { game: game + 1 }), ...list].join('\n')] : []),
      ...(against ? [[t('rule.mismatch', { game: game + 1 }), t('rule.declaring', { declared: winnerName(winner), rule: ruleText(against) })].join('\n')] : []),
      t('input.declareAnyway'),
    ];
    if (!confirm(parts.join('\n\n'))) return null;
    return { ...(list.length ? { confirmInconsistent: true } : {}), ...(against ? { confirmRuleMismatch: true } : {}) };
  };

  return { issueText, lines, winnerName, ruleText, confirmLock, confirmDeclare };
}
