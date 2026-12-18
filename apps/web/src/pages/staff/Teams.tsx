import { useState, type FormEvent } from 'react';
import { newId, text, type DiscordMention, type Team } from '@dto/core';
import { useI18n } from '../../i18n';
import { cleanI18n, formatPlayers, parsePlayers } from '../../lib/format';
import { useStream } from '../../lib/streamContext';
import { Empty, Field, I18nTextField, Swatch } from '../../components/common';
import { TeamMentionsField } from '../../components/Discord';
import { PrivateBadge } from '../../components/Texts';
import { useToast } from '../../lib/toast';

const PALETTE = ['#e11d48', '#0ea5e9', '#22c55e', '#f59e0b', '#a855f7', '#14b8a6', '#f97316', '#64748b'];

const blankTeam = (n: number): Team => ({ id: newId('t'), name: { primary: '' }, short: '', color: PALETTE[n % PALETTE.length]! });

export function Teams() {
  const { t, lang } = useI18n();
  const s = useStream();
  const [editing, setEditing] = useState<{ team: Team; isNew: boolean } | null>(null);
  const teams = Object.values(s.state.teams).sort((a, b) => text(a.name, lang).localeCompare(text(b.name, lang)));

  const remove = async (team: Team) => {
    if (!confirm(t('common.confirmDelete', { name: text(team.name, lang) }))) return;
    await s.append([{ type: 'team.remove', payload: { id: team.id } }]);
  };

  return (
    <div className="stack">
      <section className="card">
        <div className="row between">
          <h2>{t('teams.title')}</h2>
          <button className="btn-primary" onClick={() => setEditing({ team: blankTeam(teams.length), isNew: true })}>
            {t('teams.add')}
          </button>
        </div>
        {editing && <TeamForm key={editing.team.id} initial={editing.team} onDone={() => setEditing(null)} />}
        {teams.length === 0 ? (
          <Empty>{t('teams.empty')}</Empty>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th />
                <th>{t('common.name')}</th>
                <th>{t('teams.short')}</th>
                <th>{t('teams.players')}</th>
                <th>{t('discord.mentionsCol')}</th>
                <th>{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {teams.map((team) => (
                <tr key={team.id}>
                  <td>
                    <Swatch color={team.color} />
                  </td>
                  <td>
                    <strong>{text(team.name, lang)}</strong>
                    {(team.name.en || team.name.ja) && <div className="muted small">{[team.name.primary, team.name.en, team.name.ja].filter(Boolean).join(' / ')}</div>}
                  </td>
                  <td>{team.short}</td>
                  <td className="small">{(team.players ?? []).map((p) => text(p, lang)).join(', ')}</td>
                  <td className="small">
                    {s.privateInfo?.teams[team.id]?.mentions.length ? t('discord.mentionCount', { n: s.privateInfo.teams[team.id]!.mentions.length }) : '—'}
                  </td>
                  <td>
                    <div className="row">
                      <button className="btn-sm" onClick={() => setEditing({ team: structuredClone(team), isNew: false })}>
                        {t('common.edit')}
                      </button>
                      <button className="btn-sm btn-danger" onClick={() => remove(team)}>
                        {t('common.delete')}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function TeamForm({ initial, onDone }: { initial: Team; onDone: () => void }) {
  const { t } = useI18n();
  const s = useStream();
  const [team, setTeam] = useState(initial);
  const [players, setPlayers] = useState(formatPlayers(initial.players));
  const toast = useToast();
  const savedMentions = s.privateInfo?.teams[initial.id]?.mentions ?? [];
  const [mentions, setMentions] = useState<DiscordMention[]>(savedMentions);
  const mentionsChanged = JSON.stringify(mentions) !== JSON.stringify(savedMentions);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const pl = parsePlayers(players);
    const payload: Team = {
      id: team.id,
      name: cleanI18n(team.name),
      short: team.short.trim().slice(0, 8),
      color: team.color,
      ...(team.logoUrl?.trim() ? { logoUrl: team.logoUrl.trim() } : {}),
      ...(pl.length ? { players: pl } : {}),
    };
    if (!(await s.append([{ type: 'team.upsert', payload }]))) return;
    // Mentions are private notes: saved once the team exists.
    if (mentionsChanged) {
      try {
        s.setPrivateInfo(await s.api.putPrivateTeam(team.id, { mentions }));
      } catch (err) {
        toast.error(err);
        return;
      }
    }
    onDone();
  };

  return (
    <form className="editor stack" onSubmit={save}>
      <I18nTextField label={t('common.name')} value={team.name} onChange={(name) => setTeam({ ...team, name })} />
      <div className="row wrap">
        <Field label={t('teams.short')}>
          <input value={team.short} maxLength={8} onChange={(e) => setTeam({ ...team, short: e.target.value })} />
        </Field>
        <Field label={t('common.color')}>
          <input type="color" value={team.color} onChange={(e) => setTeam({ ...team, color: e.target.value })} />
        </Field>
        <Field label={t('teams.logoUrl')} className="grow">
          <input type="url" value={team.logoUrl ?? ''} onChange={(e) => setTeam({ ...team, logoUrl: e.target.value })} />
        </Field>
      </div>
      <Field label={t('teams.players')}>
        <textarea rows={4} value={players} onChange={(e) => setPlayers(e.target.value)} placeholder="Player | Player | プレイヤー" />
      </Field>
      <div className="hint">{t('teams.playersHint')}</div>
      {s.privateInfo !== null && (
        <div className="stack">
          <PrivateBadge />
          <TeamMentionsField value={mentions} onChange={setMentions} />
        </div>
      )}
      <div className="row">
        <button className="btn-primary">{t('common.save')}</button>
        <button type="button" className="btn-ghost" onClick={onDone}>
          {t('common.cancel')}
        </button>
      </div>
    </form>
  );
}
