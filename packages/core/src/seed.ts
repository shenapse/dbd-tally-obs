import type { EventInput } from './schema';
import type { EventConfig, MatchupConfig, TournamentState } from './types';

export interface SeedOptions {
  /** Overrides applied to the copied event config (e.g. `{ sandbox: true }`). */
  config?: Partial<EventConfig>;
  /** Also copy operator slot overrides (e.g. group advancers placed into a bracket). Default false. */
  includeOverrides?: boolean;
}

/**
 * Events that rebuild an event's *structure* (config, teams, stages, groups, matchups) without any
 * input, declarations or results. Used to create rehearsal copies. Matchups are ordered so every
 * `from` slot refers to a matchup created earlier, so the batch passes `validateAgainstState`.
 */
export function configSeedEvents(state: TournamentState, opts: SeedOptions = {}): EventInput[] {
  const out: EventInput[] = [];
  const { customMetrics, defaultBestOf, hookPenalty, hookStatsCheck, killers, maps, mode, name, optionalMetrics, pickerPlaysKillerFirst, sandbox, theme, unpoweredFullHooksCheck, winnerRule } = { ...state.config, ...opts.config };
  out.push({
    type: 'config.set',
    payload: {
      name,
      mode,
      customMetrics,
      optionalMetrics,
      killers,
      maps,
      pickerPlaysKillerFirst,
      hookPenalty,
      hookStatsCheck,
      unpoweredFullHooksCheck,
      winnerRule,
      defaultBestOf,
      theme,
      sandbox,
    },
  });
  if (state.audienceFormats) out.push({ type: 'texts.set', payload: { formats: structuredClone(state.audienceFormats) } });
  for (const t of Object.values(state.teams)) out.push({ type: 'team.upsert', payload: structuredClone(t) });
  for (const { rules, ...st } of Object.values(state.stages)) {
    out.push({ type: 'stage.upsert', payload: structuredClone(st) });
    if (rules) out.push({ type: 'stage.setRules', payload: { stageId: st.id, rules: structuredClone(rules) } });
  }
  for (const g of Object.values(state.groups)) out.push({ type: 'group.upsert', payload: structuredClone(g) });

  // Topological order over `from` slots.
  const done = new Set<string>();
  const visiting = new Set<string>();
  const visit = (id: string) => {
    if (done.has(id) || visiting.has(id)) return;
    const m = state.matchups[id];
    if (!m) return;
    visiting.add(id);
    for (const slot of [m.slotA, m.slotB]) if (slot.kind === 'from') visit(slot.matchupId);
    visiting.delete(id);
    done.add(id);
    const cfg: MatchupConfig = {
      id: m.id,
      stageId: m.stageId,
      bestOf: m.bestOf,
      slotA: structuredClone(m.slotA),
      slotB: structuredClone(m.slotB),
      ...(m.groupId !== undefined ? { groupId: m.groupId } : {}),
      ...(m.context !== undefined ? { context: structuredClone(m.context) } : {}),
      ...(m.round !== undefined ? { round: m.round } : {}),
      ...(m.order !== undefined ? { order: m.order } : {}),
      ...(m.scheduledAt !== undefined ? { scheduledAt: m.scheduledAt } : {}),
    };
    out.push({ type: 'matchup.upsert', payload: cfg });
  };
  for (const id of Object.keys(state.matchups).sort()) visit(id);

  if (opts.includeOverrides) {
    for (const m of Object.values(state.matchups))
      for (const side of ['a', 'b'] as const) {
        const teamId = m.overrides[side];
        if (teamId) out.push({ type: 'slot.override', payload: { matchupId: m.id, side, teamId } });
      }
  }
  return out;
}
