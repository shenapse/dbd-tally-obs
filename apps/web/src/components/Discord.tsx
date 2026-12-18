// Discord delivery of participant matchup calls (issue #8): webhook settings, team mentions, the
// "Send to Discord" button with its confirm, and "send calls for a group".
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  canConfigure,
  charCount,
  DISCORD_MAX_CHARS,
  DISCORD_MAX_MENTIONS,
  discordCallKey,
  discordMessage,
  discordPings,
  discordRoom,
  fitText,
  groupsOfStage,
  mentionString,
  parseMentions,
  participantFormats,
  renderTextFormat,
  sortedMatchups,
  suggestedGameHalf,
  text,
  LANGS,
  type DiscordMention,
  type DiscordPings,
  type DiscordSend,
  type Lang,
  type Matchup,
  type TextFormat,
} from '@dto/core';
import { useI18n } from '../i18n';
import { ApiError } from '../lib/api';
import { fmtTime, matchupPlace, matchupTitle, teamName } from '../lib/format';
import { useStream } from '../lib/streamContext';
import { useToast } from '../lib/toast';
import { Collapsible, Field } from './common';
import { PickNow, PickTag, useGameHalfLabel, type PickSource } from './PickTag';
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
    <Collapsible
      id="texts.discord"
      title={t('discord.title')}
      extra={
        status &&
        (status.connected ? (
          <span className="tag tag-ok">{t('discord.connected')}</span>
        ) : (
          <span className="tag">{t('discord.notConnectedTag')}</span>
        ))
      }
    >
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
    </Collapsible>
  );
}

function SendLog({ sends }: { sends: DiscordSend[] }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const sentLabel = useSentLabel();
  const scopeLabel = useGameHalfLabel();
  return (
    <details>
      <summary>{t('discord.log', { n: sends.length })}</summary>
      <ul className="small discord-log">
        {sends.slice(0, 100).map((x) => {
          const m = s.state.matchups[x.matchupId];
          return (
            <li key={x.id}>
              {sentLabel(x)} · {m ? `${matchupPlace(s.state, m, lang)} · ${matchupTitle(s.state, m, lang, t('common.tbd'))}` : x.matchupId} · {x.label}
              {x.callKey.includes(':') && <span className="muted"> ({scopeLabel(callScope(x.callKey).game, callScope(x.callKey).half)})</span>}
              {x.rehearsal && <span className="tag">{t('discord.rehearsalTag')}</span>}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/** The set and half a call key was made for (see discordCallKey). */
function callScope(callKey: string): { game: number | null; half: 0 | 1 | null } {
  const g = /:g(\d+)/.exec(callKey);
  const h = /:h([01])/.exec(callKey);
  return { game: g ? Number(g[1]) : null, half: g && h ? (Number(h[1]) as 0 | 1) : null };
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

/** What staff approve: the message as shown when the confirm opened. Sends post exactly this. */
interface FrozenCall {
  content: string;
  message: string;
  prevId?: string;
}

/** "Send to Discord" for one generated participant text (`content` = the text as shown). */
export function DiscordSendButton({ call, content }: { call: DiscordCall; content: string }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const toast = useToast();
  const access = useDiscordAccess();
  const sentLabel = useSentLabel();
  const scopeLabel = useGameHalfLabel();
  const [frozen, setFrozen] = useState<FrozenCall | null>(null);
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  if (!access.canSend(call.matchupId)) return null;

  const pings = discordPings(s.state, s.privateInfo, call.matchupId);
  const message = discordMessage(pings, content, access.rehearsal);
  const prev = lastSend(s.discord?.sends, call.matchupId, call.callKey);
  const freeze = () => setFrozen({ content, message, prevId: prev?.id });
  // New data, an edit or someone else's send since the confirm opened: show it again before sending.
  const changed = !!frozen && (frozen.message !== message || frozen.prevId !== prev?.id);
  const frozenPrev = frozen?.prevId ? s.discord?.sends.find((x) => x.id === frozen.prevId) : undefined;
  const n = frozen ? charCount(frozen.message) : 0;
  const m = s.state.matchups[call.matchupId];
  const where = call.callKey.includes(':') ? callScope(call.callKey) : { game: null, half: null };

  const send = async () => {
    if (!frozen) return;
    setBusy(true);
    try {
      await sendWithRetry(
        async () => s.setDiscord((await s.api.discordSend({ ...call, content: frozen.content, resend: !!frozen.prevId })).status),
        setWait,
      );
      setFrozen(null);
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

  const title = t('discord.confirmTitle', { label: call.label });
  return (
    <>
      <button type="button" className="btn-sm" aria-expanded={!!frozen} onClick={() => (frozen ? setFrozen(null) : freeze())}>
        {prev ? t('discord.sendAgain') : t('discord.send')}
      </button>
      {prev && !frozen && <span className="tag tag-ok">{sentLabel(prev)}</span>}
      {frozen && (
        <div className="discord-confirm stack" role="group" aria-label={title}>
          <strong>{title}</strong>
          {m && (
            <div className="small">
              {matchupPlace(s.state, m, lang)} · <strong>{matchupTitle(s.state, m, lang, t('common.tbd'))}</strong> · <strong>{scopeLabel(where.game, where.half)}</strong>
            </div>
          )}
          {frozenPrev && <p className="hint warn">{t('discord.alreadySent', { when: sentLabel(frozenPrev) })}</p>}
          <div className="small">{t('discord.pings')}</div>
          <PingList pings={pings} />
          <div className="small">{t('discord.message')}</div>
          <pre className="discord-preview">{frozen.message}</pre>
          <div className={`small ${n > DISCORD_MAX_CHARS ? 'over' : 'muted'}`}>
            {t('texts.countMax', { n, max: DISCORD_MAX_CHARS })}
            {n > DISCORD_MAX_CHARS && <span role="status"> — {t('discord.tooLong')}</span>}
          </div>
          {changed && (
            <p className="hint warn" role="status">
              {t('discord.changedOpen')}{' '}
              <button type="button" className="btn-sm" onClick={freeze} disabled={busy}>
                {t('discord.showNew')}
              </button>
            </p>
          )}
          {wait > 0 && <p className="hint" role="status">{t('discord.waiting', { s: wait })}</p>}
          <div className="row">
            <button type="button" className="btn-primary btn-sm" disabled={busy || changed || n > DISCORD_MAX_CHARS} onClick={send}>
              {frozen.prevId ? t('discord.sendAgain') : t('discord.send')}
            </button>
            <button type="button" className="btn-sm btn-ghost" disabled={busy} onClick={() => setFrozen(null)}>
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

/** The set and half chosen for one matchup's call; taken from the suggestion once, then only staff change it. */
interface RowPick {
  game: number;
  half: 0 | 1;
  source: PickSource;
}

type Skip = '' | 'tbd' | 'empty' | 'tooLong';

/** One matchup's call as it would be sent with a given pick. */
interface Built {
  call: DiscordCall;
  game: number | null;
  half: 0 | 1 | null;
  content: string | null;
  message: string | null;
  /** Why it can't be sent ('' = it can). */
  skip: Skip;
  prev?: DiscordSend;
  pings: DiscordPings;
}

interface GroupItem extends Built {
  m: Matchup;
  pick: RowPick;
  /** A newer suggestion than a stale pre-selected one; offered, never applied by itself. */
  sugg: { game: number; half: 0 | 1; reason: PickSource } | null;
}

/** A reviewed call: sending posts exactly `content`. */
interface Reviewed extends Built {
  matchupId: string;
  pick: RowPick;
  content: string;
  message: string;
}

const fromSuggestion = (m: Matchup): RowPick => {
  const g = suggestedGameHalf(m);
  return { game: g.game, half: g.half, source: g.reason };
};

/** Organizer/operator: send one participant text for every matchup of a stage or group. */
export function DiscordGroupSend({ lang: initialLang, maxChars }: { lang: Lang; maxChars?: number }) {
  const { t, lang: uiLang } = useI18n();
  const s = useStream();
  const toast = useToast();
  const access = useDiscordAccess();
  const sentLabel = useSentLabel();
  const scopeLabel = useGameHalfLabel();
  const formats = participantFormats(s.privateInfo?.event);
  const [stageId, setStageId] = useState('');
  const [groupId, setGroupId] = useState('');
  const [formatId, setFormatId] = useState(formats[0]?.id ?? '');
  const [lang, setLang] = useState<Lang>(initialLang);
  const [picks, setPicks] = useState<Record<string, RowPick>>({});
  /** Ticks staff set; a row without one is ticked when sendable and not sent yet. */
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [bulk, setBulk] = useState<{ game: number; half: 0 | 1 }>({ game: 0, half: 0 });
  const [review, setReview] = useState<{ at: number; items: Reviewed[] } | null>(null);
  const [progress, setProgress] = useState<{ i: number; n: number; wait: number } | null>(null);
  const stopRef = useRef(false);
  const groupLabel = useId();
  const formatLabel = useId();
  const langLabel = useId();

  const format: TextFormat | undefined = formats.find((f) => f.id === formatId) ?? formats[0];
  const level = format?.level ?? 'matchup';
  const groups = stageId ? groupsOfStage(s.state, stageId) : [];
  const rehearsal = !!s.state.config.sandbox;
  const matchups = useMemo(
    () => (stageId ? sortedMatchups(s.state, stageId).filter((m) => !groupId || m.groupId === groupId) : []),
    [s.version, stageId, groupId],
  );

  // Take each matchup's suggestion once, when it first shows up; it never moves by itself afterwards.
  const ids = matchups.map((m) => m.id).join('|');
  useEffect(() => {
    if (matchups.every((m) => picks[m.id])) return;
    setPicks((p) => {
      const next = { ...p };
      for (const m of matchups) next[m.id] ??= fromSuggestion(m);
      return next;
    });
  }, [ids]);

  const selKey = `${stageId}|${groupId}|${format?.id}|${lang}`;
  useEffect(() => setTicks({}), [selKey]);

  const build = (m: Matchup, p: RowPick, viewTs: number): Built => {
    const game = level === 'matchup' ? null : p.game;
    const half = level === 'half' ? p.half : null;
    const call = { matchupId: m.id, callKey: discordCallKey(format!.id, game, half), label: text(format!.name, uiLang) };
    const pings = discordPings(s.state, s.privateInfo, m.id);
    const prev = lastSend(s.discord?.sends, m.id, call.callKey);
    const none = { call, game, half, content: null, message: null, prev, pings };
    if (pings.teams.length < 2) return { ...none, skip: 'tbd' };
    const gen = renderTextFormat(s.state, format!, { matchupId: m.id, game, half }, lang, 'participant', {
      viewTs,
      privateEvent: s.privateInfo?.event,
      privateMatchup: s.privateInfo?.matchups[m.id],
    });
    if (!gen || !gen.text.trim()) return { ...none, skip: 'empty' };
    const room = discordRoom(pings, rehearsal);
    const content = fitText(gen, maxChars === undefined ? room : Math.min(maxChars, room));
    return { ...none, content, message: discordMessage(pings, content, rehearsal), skip: charCount(content) > room ? 'tooLong' : '' };
  };

  const items: GroupItem[] = useMemo(() => {
    if (!format) return [];
    const now = s.serverNow();
    return matchups.map((m): GroupItem => {
      const pick = picks[m.id] ?? fromSuggestion(m);
      let sugg: GroupItem['sugg'] = null;
      if (pick.source !== 'chosen' && level !== 'matchup') {
        const g = suggestedGameHalf(m);
        if (g.game !== pick.game || (level === 'half' && g.half !== pick.half)) sugg = g;
      }
      return { ...build(m, pick, now), m, pick, sugg };
    });
  }, [s.version, s.privateInfo, s.discord, matchups, picks, format, level, lang, uiLang, maxChars, rehearsal]);

  // After review: rebuild each reviewed call as it was reviewed; any difference blocks sending.
  const changed: Set<string> = useMemo(() => {
    const out = new Set<string>();
    if (!review || progress) return out;
    for (const x of review.items) {
      const m = s.state.matchups[x.matchupId];
      const b = m && build(m, x.pick, review.at);
      if (!b || b.skip || b.message !== x.message || b.prev?.id !== x.prev?.id) out.add(x.matchupId);
    }
    return out;
  }, [review, progress, s.version, s.privateInfo, s.discord, maxChars]);

  if (!access.connected || !(s.me?.role === 'organizer' || s.me?.role === 'operator')) return null;

  const ticked = (x: GroupItem) => !x.skip && (ticks[x.m.id] ?? !x.prev);
  const chosen = items.filter(ticked);
  const setTick = (id: string, on: boolean) => setTicks((p) => ({ ...p, [id]: on }));
  /** Change picks; those rows' ticks go back to the default for their new call. */
  const repick = (next: Record<string, RowPick>) => {
    setPicks((p) => ({ ...p, ...next }));
    setTicks((p) => Object.fromEntries(Object.entries(p).filter(([id]) => !(id in next))));
  };
  const place = (m: Matchup) => matchupPlace(s.state, m, uiLang);
  const title = (m: Matchup) => matchupTitle(s.state, m, uiLang, t('common.tbd'));
  const maxGames = Math.max(1, ...items.map((x) => x.m.games.length));

  const applyAll = () => {
    const next: Record<string, RowPick> = {};
    let missing = 0;
    for (const x of items) {
      if (x.m.games[bulk.game]) next[x.m.id] = { game: bulk.game, half: level === 'half' ? bulk.half : x.pick.half, source: 'chosen' };
      else missing++;
    }
    repick(next);
    if (missing) toast.push('info', t('discord.noSuchSet', { n: missing, set: t('input.game', { n: bulk.game + 1 }) }));
  };
  const suggestAll = () => repick(Object.fromEntries(items.map((x) => [x.m.id, fromSuggestion(x.m)])));

  const startReview = () => {
    const at = s.serverNow();
    const reviewed: Reviewed[] = [];
    for (const x of chosen) {
      const b = build(x.m, x.pick, at);
      if (!b.skip && b.content && b.message) reviewed.push({ ...b, content: b.content, message: b.message, matchupId: x.m.id, pick: x.pick });
    }
    setReview({ at, items: reviewed });
  };

  const run = async () => {
    if (!review) return;
    stopRef.current = false;
    let sent = 0;
    try {
      for (const [i, x] of review.items.entries()) {
        if (stopRef.current) break;
        setProgress({ i: i + 1, n: review.items.length, wait: 0 });
        try {
          await sendWithRetry(
            async () => s.setDiscord((await s.api.discordSend({ ...x.call, content: x.content, resend: !!x.prev })).status),
            (wait) => setProgress({ i: i + 1, n: review.items.length, wait }),
            () => stopRef.current,
          );
          sent++;
        } catch (e) {
          const m = s.state.matchups[x.matchupId];
          toast.push('error', t('discord.stoppedAt', { m: m ? `${place(m)} · ${title(m)}` : x.matchupId, n: sent }));
          toast.error(e);
          return;
        }
      }
      toast.push('success', t('discord.sentN', { n: sent }));
    } finally {
      setProgress(null);
      setReview(null);
    }
  };

  const locked = !!review || !!progress;
  return (
    <Collapsible
      id="texts.discordGroup"
      heading="h3"
      title={
        <>
          {t('discord.groupTitle')} <span className="tag tag-beta">{t('common.beta')}</span>
        </>
      }
      extra={progress && <span className="tag tag-warn">{t('discord.progress', { i: progress.i, n: progress.n })}</span>}
    >
      <p className="hint">{t('discord.groupHint')}</p>
      <p className="hint">{t('discord.groupBeta')}</p>
      <fieldset className="plain-fieldset" disabled={locked}>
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
          <div className="field">
            <span id={langLabel}>{t('texts.lang')}</span>
            <div className="seg" role="group" aria-labelledby={langLabel}>
              {LANGS.map((l) => (
                <button key={l} type="button" className={lang === l ? 'on' : ''} aria-pressed={lang === l} onClick={() => setLang(l)}>
                  {l === 'en' ? 'EN' : '日本語'}
                </button>
              ))}
            </div>
          </div>
        </div>
        {format && <p className="hint">{t(`discord.level.${level}`)}</p>}
        {format && level !== 'matchup' && items.length > 0 && (
          <>
            <p className="hint">{t('pick.hint')}</p>
            <div className="row wrap tight-row">
              <span className="small">{t('discord.setAll')}</span>
              <select aria-label={`${t('discord.setAll')}: ${t('texts.game')}`} value={bulk.game} onChange={(e) => setBulk({ ...bulk, game: Number(e.target.value) })}>
                {Array.from({ length: maxGames }, (_, i) => (
                  <option key={i} value={i}>
                    {t('input.game', { n: i + 1 })}
                  </option>
                ))}
              </select>
              {level === 'half' && (
                <select aria-label={`${t('discord.setAll')}: ${t('texts.half')}`} value={bulk.half} onChange={(e) => setBulk({ ...bulk, half: Number(e.target.value) as 0 | 1 })}>
                  <option value={0}>{t('input.half', { n: 1 })}</option>
                  <option value={1}>{t('input.half', { n: 2 })}</option>
                </select>
              )}
              <button type="button" className="btn-sm" onClick={applyAll}>
                {t('common.apply')}
              </button>
              <button type="button" className="btn-sm btn-ghost" onClick={suggestAll}>
                {t('discord.useSuggestions')}
              </button>
            </div>
          </>
        )}
      </fieldset>

      {review ? (
        <div className="discord-confirm stack">
          <strong>{t('discord.confirmGroup', { n: review.items.length })}</strong>
          {review.items.some((x) => x.prev) && <p className="hint warn">{t('discord.groupResend', { n: review.items.filter((x) => x.prev).length })}</p>}
          {rehearsal && <p className="hint">{t('discord.rehearsalNoPing')}</p>}
          <ol className="discord-review">
            {review.items.map((x) => {
              const m = s.state.matchups[x.matchupId];
              return (
                <li key={x.matchupId} className="stack">
                  <div>
                    {m ? place(m) : x.matchupId}
                    {m && (
                      <>
                        {' · '}
                        <strong>{title(m)}</strong>
                      </>
                    )}
                    {' · '}
                    <strong>{scopeLabel(x.game, x.half)}</strong>
                    {x.prev && <span className="tag tag-warn">{sentLabel(x.prev)}</span>}
                    {changed.has(x.matchupId) && <span className="tag tag-danger">{t('discord.changed')}</span>}
                  </div>
                  <PingList pings={x.pings} />
                  <pre className="discord-preview">{x.message}</pre>
                </li>
              );
            })}
          </ol>
          {progress ? (
            <div className="row" role="status">
              <span>{progress.wait > 0 ? t('discord.waiting', { s: progress.wait }) : t('discord.progress', { i: progress.i, n: progress.n })}</span>
              <button type="button" className="btn-sm btn-danger" onClick={() => (stopRef.current = true)}>
                {t('discord.stop')}
              </button>
            </div>
          ) : (
            <>
              {changed.size > 0 && (
                <p className="hint warn" role="status">
                  {t('discord.changedN', { n: changed.size })}
                </p>
              )}
              <div className="row wrap">
                <button type="button" className="btn-primary btn-sm" disabled={!review.items.length || changed.size > 0} onClick={run}>
                  {t('discord.sendN', { n: review.items.length })}
                </button>
                {changed.size > 0 && (
                  <button type="button" className="btn-sm" onClick={startReview}>
                    {t('discord.reviewAgain')}
                  </button>
                )}
                <button type="button" className="btn-sm btn-ghost" onClick={() => setReview(null)}>
                  {t('discord.backToList')}
                </button>
              </div>
            </>
          )}
        </div>
      ) : items.length === 0 ? (
        <p className="hint">{t('texts.noMatchupsHere')}</p>
      ) : (
        <>
          <ul className="discord-group">
            {items.map((x) => (
              <li key={x.m.id} className="discord-row">
                <label className="check">
                  <input type="checkbox" disabled={!!x.skip} checked={ticked(x)} onChange={(e) => setTick(x.m.id, e.target.checked)} />
                  <span className="discord-row-name">
                    <span className="small muted">{place(x.m)}</span>
                    <strong>{title(x.m)}</strong>
                  </span>
                </label>
                <div className="row wrap tight-row">
                  {level !== 'matchup' && (
                    <select
                      aria-label={`${t('texts.game')}: ${place(x.m)}`}
                      value={x.pick.game}
                      onChange={(e) => repick({ [x.m.id]: { ...x.pick, game: Number(e.target.value), source: 'chosen' } })}
                    >
                      {x.m.games.map((_, i) => (
                        <option key={i} value={i}>
                          {t('input.game', { n: i + 1 })}
                        </option>
                      ))}
                    </select>
                  )}
                  {level === 'half' && (
                    <select
                      aria-label={`${t('texts.half')}: ${place(x.m)}`}
                      value={x.pick.half}
                      onChange={(e) => repick({ [x.m.id]: { ...x.pick, half: Number(e.target.value) as 0 | 1, source: 'chosen' } })}
                    >
                      <option value={0}>{t('input.half', { n: 1 })}</option>
                      <option value={1}>{t('input.half', { n: 2 })}</option>
                    </select>
                  )}
                  {level !== 'matchup' && <PickTag source={x.pick.source} />}
                  {x.skip && <span className="tag tag-warn">{t(`discord.skip.${x.skip}`)}</span>}
                  {x.prev && <span className="tag tag-ok">{sentLabel(x.prev)}</span>}
                  {!x.skip && x.pings.teams.some((tp) => !tp.mentions.length) && <span className="tag tag-warn">{t('discord.someNoMentions')}</span>}
                  {x.sugg && (
                    <PickNow
                      game={x.sugg.game}
                      half={level === 'half' ? x.sugg.half : null}
                      onUse={() => repick({ [x.m.id]: { game: x.sugg!.game, half: x.sugg!.half, source: x.sugg!.reason } })}
                    />
                  )}
                </div>
                {x.message && (
                  <details className="small">
                    <summary>{t('discord.message')}</summary>
                    <pre className="discord-preview">{x.message}</pre>
                  </details>
                )}
              </li>
            ))}
          </ul>
          <div className="row">
            <button type="button" className="btn-sm" disabled={!chosen.length} onClick={startReview}>
              {t('discord.reviewN', { n: chosen.length })}
            </button>
          </div>
        </>
      )}
    </Collapsible>
  );
}
