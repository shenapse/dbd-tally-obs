import { useEffect, useState } from 'react';
import { groupsOfStage, matchupContext, seriesScore, sortedMatchups, sortedStages, text, type Matchup, type TournamentState } from '@dto/core';
import { useI18n } from '../i18n';
import { matchupTitle } from '../lib/format';
import { Field } from './common';

interface Section {
  stageId: string;
  /** '' = every matchup of the stage. */
  groupId: string;
}

function sectionOf(state: TournamentState, matchupId: string | null): Section {
  const m = matchupId ? state.matchups[matchupId] : undefined;
  if (m && state.stages[m.stageId]) return { stageId: m.stageId, groupId: m.groupId && state.groups[m.groupId] ? m.groupId : '' };
  const live = sortedMatchups(state).find((x) => x.live && !x.declaredWinner);
  return { stageId: live?.stageId ?? sortedStages(state)[0]?.id ?? '', groupId: '' };
}

const inSection = (sec: Section) => (m: Matchup) => m.stageId === sec.stageId && (!sec.groupId || m.groupId === sec.groupId);

/** The matchup to show when a section is picked: the one on air, else the next undecided, else the first. */
function defaultIn(list: Matchup[]): string | null {
  return (list.find((m) => m.live && !m.declaredWinner) ?? list.find((m) => !m.declaredWinner) ?? list[0])?.id ?? null;
}

/**
 * Structured matchup choice: stage, then group (when the stage has groups), then a matchup of
 * that section. Follows `value` when it is changed from outside.
 */
export function MatchupPicker({
  state,
  value,
  onChange,
}: {
  state: TournamentState;
  value: string | null;
  onChange: (matchupId: string | null) => void;
}) {
  const { t, lang } = useI18n();
  const [picked, setSec] = useState<Section>(() => sectionOf(state, value));
  const stages = sortedStages(state);
  // Stages and groups can be removed or added while this is open.
  const sec: Section = state.stages[picked.stageId]
    ? { stageId: picked.stageId, groupId: state.groups[picked.groupId]?.stageId === picked.stageId ? picked.groupId : '' }
    : { stageId: stages[0]?.id ?? '', groupId: '' };
  const groups = sec.stageId ? groupsOfStage(state, sec.stageId) : [];
  const list = sortedMatchups(state).filter(inSection(sec));

  // A matchup picked elsewhere (e.g. the caster's on-air matchup) moves the section to it.
  useEffect(() => {
    const m = value ? state.matchups[value] : undefined;
    if (m && !inSection(sec)(m)) setSec(sectionOf(state, value));
  }, [value]);

  const pickSection = (next: Section) => {
    setSec(next);
    onChange(defaultIn(sortedMatchups(state).filter(inSection(next))));
  };

  const stageLabel = text(state.stages[sec.stageId]?.label, lang);
  const groupLabel = sec.groupId ? text(state.groups[sec.groupId]?.label, lang) : '';
  const label = (m: Matchup) => {
    const ctx = matchupContext(state, m, lang);
    const title = matchupTitle(state, m, lang, t('common.tbd'));
    const where = ctx === stageLabel || ctx === groupLabel ? '' : `${ctx} — `;
    let status = '';
    if (m.declaredWinner) {
      const sc = seriesScore(m);
      status = ` (${sc.a}–${sc.b} ✓)`;
    } else if (m.live) status = ` ● ${t('live.onAir')}`;
    return where + title + status;
  };

  return (
    <div className="row wrap">
      <Field label={t('common.stage')}>
        <select value={sec.stageId} onChange={(e) => pickSection({ stageId: e.target.value, groupId: '' })}>
          {stages.map((st) => (
            <option key={st.id} value={st.id}>
              {text(st.label, lang)}
            </option>
          ))}
        </select>
      </Field>
      {groups.length > 0 && (
        <Field label={t('common.group')}>
          <select value={sec.groupId} onChange={(e) => pickSection({ ...sec, groupId: e.target.value })}>
            <option value="">{t('texts.allGroups')}</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {text(g.label, lang)}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label={t('texts.matchup')} className="grow">
        <select value={value && list.some((m) => m.id === value) ? value : ''} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">{list.length ? t('caster.noMatchup') : t('texts.noMatchupsHere')}</option>
          {list.map((m) => (
            <option key={m.id} value={m.id}>
              {label(m)}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}
