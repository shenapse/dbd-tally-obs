// Discord delivery of participant match calls (issue #8): webhook settings, team mentions, the
// "Send to Discord" button with its confirm, and "send calls for a group".
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  canConfigure,
  charCount,
  currentGameHalf,
  DISCORD_MAX_CHARS,
  DISCORD_MAX_MENTIONS,
  discordCallKey,
  discordMessage,
  discordPings,
  discordRoom,
  fitText,
  groupsOfStage,
  matchupContext,
  mentionString,
  parseMentions,
  participantFormats,
  renderTextFormat,
  sortedMatchups,
  text,
  type DiscordMention,
  type DiscordPings,
  type DiscordSend,
  type Lang,
  type Matchup,
  type TextFormat,
} from '@dto/core';
import { useI18n } from '../i18n';
import { ApiError } from '../lib/api';
import { fmtTime, matchupTitle, shortMatchupLabel, teamName } from '../lib/format';
import { useStream } from '../lib/streamContext';
import { useToast } from '../lib/toast';
import { Field } from './common';
import { StagePicker } from './StagePicker';

// ---------------- shared helpers ----------------

/** What the current link may do with Discord. */
export function useDiscordAccess() {
  const s = useStream();
  const role = s.me?.role;
  const rehearsal = !!s.state.config.sandbox;
  const connected = !!s.discord?.connected;
  const canSend = (matchupId: string) =>
    connected &&
    (role === 'organizer' || role === 'operator' || (role === 'inputter' && s.claims.some((c) => c.matchupId === matchupId && c.linkId === s.me?.linkId)));
  return { connected, rehearsal, canSend, canConfigure: !!role && canConfigure(role) };
}

/** Most recent send of one call, if any. */
export function lastSend(sends: readonly DiscordSend[] | undefined, matchupId: string, callKey: string): DiscordSend | undefined {
  return sends?.find((x) => x.matchupId === matchupId && x.callKey === callKey);
}

function useSentLabel() {
  const { t, lang } = useI18n();
  const s = useStream();
  return (x: DiscordSend) => t('discord.sentBy', { time: fmtTime(x.ts, lang), who: s.actors.get(x.actor)?.label ?? t('discord.someone') });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * POST one call. Waits out Discord rate limits the server hands back (up to `maxWaits` times),
 * reporting the wait through `onWait`. Throws ApiError otherwise.
 */
async function sendWithRetry(
  send: () => Promise<unknown>,
  onWait: (seconds: number) => void,
  cancelled: () => boolean = () => false,
  maxWaits = 5,
): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await send();
      return;
    } catch (e) {
      const limited = e instanceof ApiError && e.status === 429 && i < maxWaits;
      if (!limited || cancelled()) throw e;
      const ms = e.code === 'discord_rate_limited' && Number(e.message) > 0 ? Number(e.message) : (e.retryAfter ?? 2) * 1000;
      onWait(Math.ceil(ms / 1000));
      await sleep(ms + 250);
      if (cancelled()) throw e;
    }
  }
}

function PingList({ pings }: { pings: DiscordPings }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const rehearsal = !!s.state.config.sandbox;
  if (!pings.teams.length) return <p className="hint">{t('discord.noTeams')}</p>;
  return (
    <ul className="discord-pings small">
      {pings.teams.map((tp) => (
        <li key={tp.teamId}>
          <strong>{teamName(s.state, tp.teamId, lang)}</strong>:{' '}
          {tp.mentions.length ? (
            tp.mentions.map((m) => <MentionTag key={`${m.kind}${m.id}`} m={m} />)
          ) : (
            <span className="tag tag-warn">{t('discord.noMentions')}</span>
          )}
        </li>
      ))}
      {rehearsal && <li className="hint">{t('discord.rehearsalNoPing')}</li>}
    </ul>
  );
}

function MentionTag({ m }: { m: DiscordMention }) {
  const { t } = useI18n();
  return (
    <span className="tag mention-tag" title={mentionString(m)}>
      {m.kind === 'role' ? t('discord.role') : t('discord.user')} {m.id}
    </span>
  );
}

// ---------------- settings (Texts tab, organizer/operator) ----------------

export function DiscordSettings() {
  const { t } = useI18n();
  const s = useStream();
  const toast = useToast();
  const access = useDiscordAccess();
  const [url, setUrl] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const urlId = useId();
  if (!access.canConfigure) return null;
  const status = s.discord;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      s.setDiscord(await s.api.putDiscordWebhook(url.trim()));
      setUrl('');
      setEditing(false);
      toast.push('success', t('discord.saved'));
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    if (!confirm(t('discord.confirmDisconnect'))) return;
    setBusy(true);
    try {
      s.setDiscord(await s.api.putDiscordWebhook(null));
      toast.push('success', t('discord.disconnected'));
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card stack">
      <h2>{t('discord.title')}</h2>
      <p className="hint">{t('discord.hint')}</p>
      {access.rehearsal && <p className="hint">{t('discord.rehearsalNote')}</p>}
      {status === null ? (
        <p className="hint">{t('discord.loading')}</p>
      ) : status.connected ? (
        <div className="row wrap">
          <span className="tag tag-ok">{status.webhookName ? t('discord.connectedAs', { name: status.webhookName }) : t('discord.connected')}</span>
          {!editing && (
            <button type="button" className="btn-sm" onClick={() => setEditing(true)} disabled={busy}>
              {t('discord.replace')}
            </button>
          )}
          <button type="button" className="btn-sm btn-danger" onClick={disconnect} disabled={busy}>
            {t('discord.disconnect')}
          </button>
        </div>
      ) : (
        <p className="hint">{t('discord.notConnected')}</p>
      )}
      {status !== null && (!status.connected || editing) && (
        <form className="stack" onSubmit={save}>
          <label className="field" htmlFor={urlId}>
            <span>{t('discord.webhookUrl')}</span>
          </label>
          <input
            id={urlId}
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://discord.com/api/webhooks/…"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <p className="hint">{t('discord.webhookHint')}</p>
          <div className="row">
            <button className="btn-primary btn-sm" disabled={busy || !url.trim()}>
              {t('discord.connect')}
            </button>
            {editing && (
              <button type="button" className="btn-sm btn-ghost" onClick={() => setEditing(false)}>
                {t('common.cancel')}
              </button>
            )}
          </div>
        </form>
      )}
      {status && status.sends.length > 0 && <SendLog sends={status.sends} />}
    </section>
  );
}

function SendLog({ sends }: { sends: DiscordSend[] }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const sentLabel = useSentLabel();
  return (
    <details>
      <summary>{t('discord.log', { n: sends.length })}</summary>
      <ul className="small discord-log">
        {sends.slice(0, 100).map((x) => {
          const m = s.state.matchups[x.matchupId];
          return (
            <li key={x.id}>
              {sentLabel(x)} · {m ? `${shortMatchupLabel(s.state, m, lang)} ${matchupTitle(s.state, m, lang, t('common.tbd'))}` : x.matchupId} · {x.label}
              {x.callKey.includes(':') && <span className="muted"> ({callScope(x.callKey, t)})</span>}
              {x.rehearsal && <span className="tag">{t('discord.rehearsalTag')}</span>}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function callScope(callKey: string, t: ReturnType<typeof useI18n>['t']): string {
  const g = /:g(\d+)/.exec(callKey);
  const h = /:h(\d)/.exec(callKey);
  return [g ? t('input.game', { n: Number(g[1]) + 1 }) : '', h ? t('input.half', { n: Number(h[1]) + 1 }) : ''].filter(Boolean).join(' · ');
}

// ---------------- team mentions (Teams tab) ----------------

/** Editor for one team's mentions; controlled (saved with the team form). */
export function TeamMentionsField({ value, onChange }: { value: DiscordMention[]; onChange: (m: DiscordMention[]) => void }) {
  const { t } = useI18n();
  const [paste, setPaste] = useState('');
  const [bare, setBare] = useState<DiscordMention['kind']>('role');
  const [invalid, setInvalid] = useState<string[]>([]);
  const pasteId = useId();
  const kindId = useId();
  const add = () => {
    const r = parseMentions(paste, bare);
    const next = [...value];
    for (const m of r.mentions) if (!next.some((x) => x.kind === m.kind && x.id === m.id)) next.push(m);
    onChange(next.slice(0, DISCORD_MAX_MENTIONS));
    setInvalid(r.invalid);
    setPaste(r.invalid.join(' '));
  };
  return (
    <fieldset className="stack discord-mentions">
      <legend>{t('discord.mentions')}</legend>
      <p className="hint">{t('discord.mentionsHint')}</p>
      {value.length > 0 && (
        <ul className="chips">
          {value.map((m) => (
            <li key={`${m.kind}${m.id}`} className="chip">
              {m.kind === 'role' ? t('discord.role') : t('discord.user')} <code>{m.id}</code>
              <button
                type="button"
                className="chip-x"
                aria-label={`${t('common.remove')}: ${mentionString(m)}`}
                onClick={() => onChange(value.filter((x) => x !== m))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="row wrap">
        <label className="sr-only" htmlFor={pasteId}>
          {t('discord.paste')}
        </label>
        <input
          id={pasteId}
          className="grow"
          value={paste}
          placeholder={t('discord.paste')}
          onChange={(e) => setPaste(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
        />
        <label htmlFor={kindId} className="small">
          {t('discord.bareKind')}
        </label>
        <select id={kindId} value={bare} onChange={(e) => setBare(e.target.value as DiscordMention['kind'])}>
          <option value="role">{t('discord.role')}</option>
          <option value="user">{t('discord.user')}</option>
        </select>
        <button type="button" className="btn-sm" onClick={add} disabled={!paste.trim() || value.length >= DISCORD_MAX_MENTIONS}>
          {t('common.add')}
        </button>
      </div>
      {invalid.length > 0 && (
        <p className="hint warn" role="status">
          {t('discord.invalid', { list: invalid.join(' ') })}
        </p>
      )}
    </fieldset>
  );
}

// ---------------- one call: button + confirm ----------------

export interface DiscordCall {
  matchupId: string;
  callKey: string;
  label: string;
}

/** "Send to Discord" for one generated participant text (`content` = the text as shown). */
export function DiscordSendButton({ call, content }: { call: DiscordCall; content: string }) {
  const { t } = useI18n();
  const s = useStream();
  const toast = useToast();
  const access = useDiscordAccess();
  const sentLabel = useSentLabel();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  if (!access.canSend(call.matchupId)) return null;

  const pings = discordPings(s.state, s.privateInfo, call.matchupId);
  const message = discordMessage(pings, content, access.rehearsal);
  const n = charCount(message);
  const prev = lastSend(s.discord?.sends, call.matchupId, call.callKey);

  const send = async () => {
    setBusy(true);
    try {
      await sendWithRetry(
        async () => s.setDiscord((await s.api.discordSend({ ...call, content, resend: !!prev })).status),
        setWait,
      );
      setOpen(false);
      toast.push('success', t('discord.sent'));
    } catch (e) {
      // Someone else sent it meanwhile: the pushed status now shows it; ask again.
      if (e instanceof ApiError && e.code === 'already_sent') toast.push('error', t('discord.sentMeanwhile'));
      else toast.error(e);
    } finally {
      setBusy(false);
      setWait(0);
    }
  };

  return (
    <>
      <button type="button" className="btn-sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        {prev ? t('discord.sendAgain') : t('discord.send')}
      </button>
      {prev && !open && <span className="tag tag-ok">{sentLabel(prev)}</span>}
      {open && (
        <div className="discord-confirm stack" role="group" aria-label={t('discord.confirmTitle')}>
          <strong>{t('discord.confirmTitle')}</strong>
          {prev && <p className="hint warn">{t('discord.alreadySent', { when: sentLabel(prev) })}</p>}
          <div className="small">{t('discord.pings')}</div>
          <PingList pings={pings} />
          <div className="small">{t('discord.message')}</div>
          <pre className="discord-preview">{message}</pre>
          <div className={`small ${n > DISCORD_MAX_CHARS ? 'over' : 'muted'}`}>
            {t('texts.countMax', { n, max: DISCORD_MAX_CHARS })}
            {n > DISCORD_MAX_CHARS && <span role="status"> — {t('discord.tooLong')}</span>}
          </div>
          {wait > 0 && <p className="hint" role="status">{t('discord.waiting', { s: wait })}</p>}
          <div className="row">
            <button type="button" className="btn-primary btn-sm" disabled={busy || n > DISCORD_MAX_CHARS} onClick={send}>
              {prev ? t('discord.sendAgain') : t('discord.send')}
            </button>
            <button type="button" className="btn-sm btn-ghost" disabled={busy} onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

/** The longest text that fits a Discord message for this matchup (with mentions), given the user's limit. */
export function useDiscordLimit(matchupId: string | null, maxChars?: number): number | undefined {
  const s = useStream();
  if (!matchupId || !s.discord?.connected) return maxChars;
  const room = discordRoom(discordPings(s.state, s.privateInfo, matchupId), !!s.state.config.sandbox);
  return maxChars === undefined ? room : Math.min(maxChars, room);
}

// ---------------- a whole group ----------------

/** Which scope a group send renders each matchup's text at. */
type GroupScope = 'half' | 'game' | 'matchup';

interface GroupItem {
  m: Matchup;
  call: DiscordCall;
  content: string | null;
  /** Why it can't be sent ('' = it can). */
  skip: '' | 'tbd' | 'empty' | 'tooLong';
  prev?: DiscordSend;
  pings: DiscordPings;
}

/** Organizer/operator: send one participant text for every matchup of a stage or group. */
export function DiscordGroupSend({ lang, maxChars }: { lang: Lang; maxChars?: number }) {
  const { t, lang: uiLang } = useI18n();
  const s = useStream();
  const toast = useToast();
  const access = useDiscordAccess();
  const sentLabel = useSentLabel();
  const formats = participantFormats(s.privateInfo?.event);
  const [stageId, setStageId] = useState('');
  const [groupId, setGroupId] = useState('');
  const [formatId, setFormatId] = useState(formats[0]?.id ?? '');
  const [scopeKind, setScopeKind] = useState<GroupScope>('half');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState<{ i: number; n: number; wait: number } | null>(null);
  const stopRef = useRef(false);
  const groupLabel = useId();
  const formatLabel = useId();
  const scopeLabel = useId();

  const format: TextFormat | undefined = formats.find((f) => f.id === formatId) ?? formats[0];
  const groups = stageId ? groupsOfStage(s.state, stageId) : [];
  const rehearsal = !!s.state.config.sandbox;

  const items: GroupItem[] = useMemo(() => {
    if (!format || !stageId) return [];
    return sortedMatchups(s.state, stageId)
      .filter((m) => !groupId || m.groupId === groupId)
      .map((m): GroupItem => {
        const now = currentGameHalf(m);
        const game = scopeKind === 'matchup' ? null : now.game;
        const half = scopeKind === 'half' ? now.half : null;
        const call = { matchupId: m.id, callKey: discordCallKey(format.id, game, half), label: text(format.name, uiLang) };
        const pings = discordPings(s.state, s.privateInfo, m.id);
        const prev = lastSend(s.discord?.sends, m.id, call.callKey);
        if (pings.teams.length < 2) return { m, call, content: null, skip: 'tbd', prev, pings };
        const gen = renderTextFormat(s.state, format, { matchupId: m.id, game, half }, lang, 'participant', {
          viewTs: s.serverNow(),
          privateEvent: s.privateInfo?.event,
          privateMatchup: s.privateInfo?.matchups[m.id],
        });
        if (!gen || !gen.text.trim()) return { m, call, content: null, skip: 'empty', prev, pings };
        const room = discordRoom(pings, rehearsal);
        const content = fitText(gen, maxChars === undefined ? room : Math.min(maxChars, room));
        return { m, call, content, skip: charCount(content) > room ? 'tooLong' : '', prev, pings };
      });
  }, [s.version, s.privateInfo, s.discord, format, scopeKind, stageId, groupId, lang, uiLang, maxChars, rehearsal]);

  // Default selection: every sendable call not sent yet.
  const selKey = `${stageId}|${groupId}|${format?.id}|${scopeKind}|${lang}`;
  useEffect(() => {
    setPicked(new Set(items.filter((x) => !x.skip && !x.prev).map((x) => x.m.id)));
    setConfirming(false);
  }, [selKey]);

  if (!access.connected || !(s.me?.role === 'organizer' || s.me?.role === 'operator')) return null;

  const chosen = items.filter((x) => !x.skip && picked.has(x.m.id));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };
  const where = (m: Matchup) => `${matchupContext(s.state, m, uiLang)} · ${shortMatchupLabel(s.state, m, uiLang)} ${matchupTitle(s.state, m, uiLang, t('common.tbd'))}`;

  const run = async () => {
    stopRef.current = false;
    let sent = 0;
    try {
      for (const [i, x] of chosen.entries()) {
        if (stopRef.current) break;
        setProgress({ i: i + 1, n: chosen.length, wait: 0 });
        try {
          await sendWithRetry(
            async () => s.setDiscord((await s.api.discordSend({ ...x.call, content: x.content!, resend: !!x.prev })).status),
            (wait) => setProgress({ i: i + 1, n: chosen.length, wait }),
            () => stopRef.current,
          );
          sent++;
        } catch (e) {
          toast.push('error', t('discord.stoppedAt', { m: where(x.m), n: sent }));
          toast.error(e);
          return;
        }
      }
      toast.push('success', t('discord.sentN', { n: sent }));
    } finally {
      setProgress(null);
      setConfirming(false);
    }
  };

  return (
    <section className="card stack">
      <h3>{t('discord.groupTitle')}</h3>
      <p className="hint">{t('discord.groupHint')}</p>
      <div className="row wrap">
        <StagePicker state={s.state} value={stageId} onChange={setStageId} />
        {groups.length > 0 && (
          <label className="field">
            <span id={groupLabel}>{t('common.group')}</span>
            <select aria-labelledby={groupLabel} value={groupId} onChange={(e) => setGroupId(e.target.value)}>
              <option value="">{t('texts.allGroups')}</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {text(g.label, uiLang)}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="field">
          <span id={formatLabel}>{t('discord.text')}</span>
          <select aria-labelledby={formatLabel} value={format?.id ?? ''} onChange={(e) => setFormatId(e.target.value)}>
            {formats.map((f) => (
              <option key={f.id} value={f.id}>
                {text(f.name, uiLang)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span id={scopeLabel}>{t('discord.scope')}</span>
          <select aria-labelledby={scopeLabel} value={scopeKind} onChange={(e) => setScopeKind(e.target.value as GroupScope)}>
            <option value="half">{t('discord.scope.half')}</option>
            <option value="game">{t('discord.scope.game')}</option>
            <option value="matchup">{t('discord.scope.matchup')}</option>
          </select>
        </label>
      </div>
      {items.length === 0 ? (
        <p className="hint">{t('texts.noMatchupsHere')}</p>
      ) : (
        <ul className="discord-group">
          {items.map((x) => (
            <li key={x.m.id}>
              <label className="check">
                <input type="checkbox" disabled={!!x.skip || !!progress} checked={!x.skip && picked.has(x.m.id)} onChange={(e) => toggle(x.m.id, e.target.checked)} />
                {where(x.m)}
              </label>{' '}
              {x.skip && <span className="tag tag-warn">{t(`discord.skip.${x.skip}`)}</span>}
              {x.prev && <span className="tag tag-ok">{sentLabel(x.prev)}</span>}
              {!x.skip && x.pings.teams.some((tp) => !tp.mentions.length) && <span className="tag tag-warn">{t('discord.someNoMentions')}</span>}
              {confirming && !x.skip && picked.has(x.m.id) && (
                <details className="small">
                  <summary>{t('discord.message')}</summary>
                  <PingList pings={x.pings} />
                  <pre className="discord-preview">{discordMessage(x.pings, x.content!, rehearsal)}</pre>
                </details>
              )}
            </li>
          ))}
        </ul>
      )}
      {progress ? (
        <div className="row" role="status">
          <span>{progress.wait > 0 ? t('discord.waiting', { s: progress.wait }) : t('discord.progress', { i: progress.i, n: progress.n })}</span>
          <button type="button" className="btn-sm btn-danger" onClick={() => (stopRef.current = true)}>
            {t('discord.stop')}
          </button>
        </div>
      ) : confirming ? (
        <div className="discord-confirm stack">
          <strong>{t('discord.confirmGroup', { n: chosen.length })}</strong>
          {chosen.some((x) => x.prev) && <p className="hint warn">{t('discord.groupResend', { n: chosen.filter((x) => x.prev).length })}</p>}
          {rehearsal && <p className="hint">{t('discord.rehearsalNoPing')}</p>}
          <div className="row">
            <button type="button" className="btn-primary btn-sm" disabled={!chosen.length} onClick={run}>
              {t('discord.sendN', { n: chosen.length })}
            </button>
            <button type="button" className="btn-sm btn-ghost" onClick={() => setConfirming(false)}>
              {t('common.cancel')}
            </button>
          </div>
        </div>
      ) : (
        <div className="row">
          <button type="button" className="btn-sm" disabled={!chosen.length} onClick={() => setConfirming(true)}>
            {t('discord.reviewN', { n: chosen.length })}
          </button>
        </div>
      )}
    </section>
  );
}
