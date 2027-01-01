import { allMetrics, text, type Lang, type LogEntry, type Matchup, type Projector, type TournamentState } from '@dto/core';
import { translate } from '../i18n';
import { formatMetric, sideName, teamName } from './format';
import { ruleChips } from './stageRules';

/** What `describeEntry` reads from the log: a Projector, or a partial log (admin activity). */
export type DescribeLog = Pick<Projector, 'entries' | 'bySeq'>;

/** Current name of a killer/map, else the last one it had in the log. */
function poolName(pool: 'killers' | 'maps', id: string, state: TournamentState, proj: DescribeLog, lang: Lang): string {
  const cur = state.config[pool].find((x) => x.id === id);
  if (cur) return text(cur.name, lang);
  for (let i = proj.entries.length - 1; i >= 0; i--) {
    const e = proj.entries[i]!;
    const hit = e.type === 'config.set' ? e.payload[pool]?.find((x) => x.id === id) : undefined;
    if (hit) return text(hit.name, lang);
  }
  return id;
}

/** Human-readable one-line description of a log entry, in `lang`. Uses the current state for names. */
export function describeEntry(e: LogEntry, state: TournamentState, proj: DescribeLog, lang: Lang): string {
  const T = (k: Parameters<typeof translate>[1], v?: Record<string, string | number>) => translate(lang, k, v);
  const ab = (m: Matchup | undefined, side: 'a' | 'b' | 'draw' | null): string => {
    if (side === null) return '—';
    if (side === 'draw') return T('common.draw');
    return m ? sideName(state, m, side, lang) : side.toUpperCase();
  };
  switch (e.type) {
    case 'config.set':
      return T('desc.config.set');
    case 'texts.set':
      return T('desc.texts.set');
    case 'team.upsert':
      return T('desc.team.upsert', { name: text(e.payload.name, lang) });
    case 'team.remove':
      return `${T('desc.team.remove')}: ${teamName(state, e.payload.id, lang, e.payload.id)}`;
    case 'stage.upsert':
      return T('desc.stage.upsert', { name: text(e.payload.label, lang) });
    case 'stage.setRules': {
      const { stageId, rules } = e.payload;
      const st = state.stages[stageId];
      const chips = ruleChips(state.config, rules ?? undefined, lang);
      return T('desc.stage.setRules', { name: st ? text(st.label, lang) : stageId, rules: chips.join(' · ') || T('stages.rules.defaults') });
    }
    case 'stage.remove':
      return T('desc.stage.remove');
    case 'group.upsert':
      return T('desc.group.upsert', { name: text(e.payload.label, lang) });
    case 'group.remove':
      return T('desc.group.remove');
    case 'matchup.upsert':
      return T('desc.matchup.upsert');
    case 'matchup.remove':
      return T('desc.matchup.remove');
    case 'slot.override':
      return T('desc.slot.override', { side: e.payload.side.toUpperCase(), team: teamName(state, e.payload.teamId, lang, '—') });
    case 'half.setKiller': {
      const m = state.matchups[e.payload.ref.matchupId];
      return T('desc.half.setKiller', { game: e.payload.ref.game + 1, half: e.payload.ref.half + 1, team: ab(m, e.payload.killer) });
    }
    case 'metric.inc':
    case 'metric.set':
    case 'timer.start':
    case 'timer.stop': {
      const def = allMetrics(state).find((m) => m.id === e.payload.metric);
      const base = { game: e.payload.ref.game + 1, half: e.payload.ref.half + 1, metric: def ? text(def.label, lang) : e.payload.metric };
      if (e.type === 'metric.inc') return T('desc.metric.inc', { ...base, delta: e.payload.delta > 0 ? `+${e.payload.delta}` : String(e.payload.delta) });
      if (e.type === 'metric.set') return T('desc.metric.set', { ...base, value: formatMetric(def, e.payload.value) });
      return T(e.type === 'timer.start' ? 'desc.timer.start' : 'desc.timer.stop', base);
    }
    case 'half.setPenalty': {
      const { ref } = e.payload;
      const penalties = (['killer', 'survivor'] as const)
        .filter((x) => e.payload[x] !== undefined)
        .map((x) => `${T(`side.${x}`)} = ${e.payload[x]}`)
        .join(', ');
      return T('desc.half.setPenalty', { game: ref.game + 1, half: ref.half + 1, penalties });
    }
    case 'half.setLock': {
      const { ref, locked } = e.payload;
      return T(locked ? 'desc.half.lock' : 'desc.half.unlock', { game: ref.game + 1, half: ref.half + 1 });
    }
    case 'game.setMap':
      return T('desc.game.setMap', { game: e.payload.game + 1, map: e.payload.map || '—' });
    case 'game.setPick': {
      const { matchupId, game, killerId, mapId, pickedBy } = e.payload;
      const parts: string[] = [];
      if (killerId !== undefined) parts.push(`${T('input.killerPick')} = ${killerId ? poolName('killers', killerId, state, proj, lang) : '—'}`);
      if (mapId !== undefined) parts.push(`${T('input.map')} = ${mapId ? poolName('maps', mapId, state, proj, lang) : '—'}`);
      if (pickedBy !== undefined) parts.push(`${T('input.pickedBy')} = ${ab(state.matchups[matchupId], pickedBy)}`);
      return T('desc.game.setPick', { game: game + 1, picks: parts.join(', ') });
    }
    case 'game.declareWinner':
      return (
        T('desc.game.declareWinner', { game: e.payload.game + 1, team: ab(state.matchups[e.payload.matchupId], e.payload.winner) }) +
        (e.payload.confirmInconsistent ? T('desc.mismatchConfirmed') : '') +
        (e.payload.confirmRuleMismatch ? T('desc.ruleMismatchConfirmed') : '')
      );
    case 'matchup.setLive':
      return e.payload.live
        ? T('desc.matchup.setLive', { game: e.payload.live.game + 1, half: e.payload.live.half + 1 })
        : T('desc.matchup.clearLive');
    case 'matchup.declareWinner':
      return T('desc.matchup.declareWinner', { team: ab(state.matchups[e.payload.matchupId], e.payload.winner) });
    case 'stage.declareResults':
      return T('desc.stage.declareResults');
    case 'revoke': {
      const target = proj.bySeq(e.payload.seq);
      return target?.type === 'revoke'
        ? T('desc.redo', { seq: target.payload.seq })
        : T('desc.revoke', { seq: e.payload.seq });
    }
  }
}

/** The active revoke entry currently disabling `seq`, if any (redo = revoke it). */
export function activeRevokerOf(proj: Projector, seq: number): LogEntry | undefined {
  for (let i = proj.entries.length - 1; i >= 0; i--) {
    const e = proj.entries[i]!;
    if (e.type === 'revoke' && e.payload.seq === seq && proj.isActive(e.seq)) return e;
  }
  return undefined;
}
