import { useEffect, useId, useState, type ReactNode } from 'react';
import {
  audienceFormats,
  canConfigure,
  charCount,
  discordCallKey,
  fitText,
  LANGS,
  participantFormats,
  renderTextFormat,
  sortedMatchups,
  suggestedGameHalf,
  text,
  type GeneratedText,
  type I18nText,
  type Lang,
  type PrivateEventInfo,
  type PrivateMatchupInfo,
  type TextAudience,
  type TextFormat,
  type TextValueOptions,
  type TournamentState,
} from '@dto/core';
import { useI18n } from '../i18n';
import { useStream } from '../lib/streamContext';
import { useToast } from '../lib/toast';
import { Collapsible, CopyButton, Empty, Field } from './common';
import { MatchupPicker } from './MatchupPicker';
import { TextFormatsEditor } from './TextFormatEditor';
import { DiscordGroupSend, DiscordSendButton, DiscordSettings, useDiscordLimit, type DiscordCall } from './Discord';
import { PickNow, PickTag, type PickSource } from './PickTag';

// ---------------- max characters (persisted per browser) ----------------

const MAX_KEY = 'dto.text.maxChars';
const MAX_DEFAULT = 200;

interface MaxChars {
  enabled: boolean;
  value: number;
}

function loadMax(): MaxChars {
  try {
    const raw = localStorage.getItem(MAX_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<MaxChars>;
      const v = Number(p.value);
      return { enabled: !!p.enabled, value: Number.isInteger(v) && v > 0 ? v : MAX_DEFAULT };
    }
  } catch {
    /* storage unavailable or bad value */
  }
  return { enabled: false, value: MAX_DEFAULT };
}

export function useMaxChars(): [MaxChars, (m: MaxChars) => void, number | undefined] {
  const [m, setM] = useState<MaxChars>(loadMax);
  const set = (next: MaxChars) => {
    setM(next);
    try {
      localStorage.setItem(MAX_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };
  return [m, set, m.enabled && m.value > 0 ? m.value : undefined];
}

export function MaxCharsControl({ value, onChange }: { value: MaxChars; onChange: (m: MaxChars) => void }) {
  const { t } = useI18n();
  const id = useId();
  return (
    <div className="row wrap tight-row">
      <label className="check">
        <input type="checkbox" checked={value.enabled} onChange={(e) => onChange({ ...value, enabled: e.target.checked })} />
        {t('texts.limitOn')}
      </label>
      <label className="sr-only" htmlFor={id}>
        {t('texts.limit')}
      </label>
      <input
        id={id}
        type="number"
        min={20}
        max={10000}
        step={10}
        value={value.value}
        disabled={!value.enabled}
        onChange={(e) => onChange({ ...value, value: Math.max(1, Math.round(Number(e.target.value) || 0)) })}
      />
      <span className="muted small">{t('texts.limitHint')}</span>
    </div>
  );
}

// ---------------- one generated text ----------------

/** Editable generated text with copy button and character counter. */
export function GeneratedBox({
  label,
  gen,
  maxChars,
  rows = 3,
  emptyHint,
  discord,
}: {
  label: string;
  gen: GeneratedText | string | null;
  maxChars?: number;
  rows?: number;
  emptyHint?: string;
  /** Participant texts: offer "Send to Discord" for this call. */
  discord?: DiscordCall;
}) {
  const { t } = useI18n();
  const id = useId();
  const chosen = gen === null ? '' : typeof gen === 'string' ? gen : fitText(gen, maxChars);
  const usedCompact = gen !== null && typeof gen !== 'string' && chosen !== gen.text;
  const [draft, setDraft] = useState(chosen);
  const [edited, setEdited] = useState(false);
  useEffect(() => {
    if (!edited) setDraft(chosen);
  }, [chosen, edited]);

  if (gen === null)
    return (
      <div className="genbox">
        <div className="genbox-head">
          <span className="field-label">{label}</span>
        </div>
        <p className="hint">{emptyHint ?? t('texts.none')}</p>
      </div>
    );

  const n = charCount(draft);
  const over = maxChars !== undefined && n > maxChars ? n - maxChars : 0;
  return (
    <div className="genbox">
      <div className="genbox-head">
        <label className="field-label" htmlFor={id}>
          {label}
        </label>
        <div className="row tight">
          {usedCompact && <span className="tag">{t('texts.compact', { n: charCount((gen as GeneratedText).text) })}</span>}
          {edited && (
            <button
              type="button"
              className="btn-sm btn-ghost"
              onClick={() => {
                setEdited(false);
                setDraft(chosen);
              }}
            >
              {t('texts.reset')}
            </button>
          )}
          <CopyButton value={draft} label={t('texts.copyLabel', { label })} />
        </div>
      </div>
      <textarea
        id={id}
        rows={rows}
        value={draft}
        aria-describedby={`${id}-count`}
        onChange={(e) => {
          setEdited(true);
          setDraft(e.target.value);
        }}
      />
      <div id={`${id}-count`} className={`genbox-count small ${over ? 'over' : 'muted'}`}>
        {maxChars !== undefined ? t('texts.countMax', { n, max: maxChars }) : t('texts.count', { n })}
        {over > 0 && <span role="status"> — {t('texts.over', { n: over })}</span>}
        {edited && <span className="muted"> · {t('texts.edited')}</span>}
      </div>
      {discord && draft.trim() && (
        <div className="row wrap tight genbox-discord">
          <DiscordSendButton call={discord} content={draft} />
        </div>
      )}
    </div>
  );
}

// ---------------- selectors ----------------

export interface TextScope {
  matchupId: string | null;
  /** 0-based; null = whole matchup. */
  game: number | null;
  /** null = whole game. */
  half: 0 | 1 | null;
  lang: Lang;
  /** Where game/half came from: a suggestion (with its reason) or staff's own choice. */
  pick?: PickSource;
}

/**
 * Scope pre-selecting the matchup's suggested (on-air, else current) game and half. It is taken once:
 * the scope never moves by itself afterwards.
 */
export function defaultScope(state: TournamentState, matchupId: string | null, lang: Lang): TextScope {
  const m = matchupId ? state.matchups[matchupId] : undefined;
  if (!m) return { matchupId, game: null, half: null, lang };
  const now = suggestedGameHalf(m);
  return { matchupId, game: now.game, half: now.half, lang, pick: now.reason };
}

export function ScopePicker({
  state,
  scope,
  onChange,
  pickMatchup = true,
}: {
  state: TournamentState;
  scope: TextScope;
  onChange: (s: TextScope) => void;
  pickMatchup?: boolean;
}) {
  const { t, lang } = useI18n();
  const langLabel = useId();
  const m = scope.matchupId ? state.matchups[scope.matchupId] : undefined;
  // A pre-selected suggestion that no longer matches is offered, never applied by itself.
  const now = m && scope.pick && scope.pick !== 'chosen' ? suggestedGameHalf(m) : null;
  const sugg = now && (now.game !== scope.game || now.half !== scope.half) ? now : null;
  return (
    <div className="stack">
      {pickMatchup && <MatchupPicker state={state} value={scope.matchupId} onChange={(id) => onChange(defaultScope(state, id, scope.lang))} />}
      <div className="row wrap">
        <Field label={t('texts.game')}>
          <select
            value={scope.game ?? ''}
            disabled={!m}
            onChange={(e) =>
              onChange({ ...scope, game: e.target.value === '' ? null : Number(e.target.value), half: e.target.value === '' ? null : scope.half, pick: 'chosen' })
            }
          >
            <option value="">{t('texts.wholeMatchup')}</option>
            {m?.games.map((_, i) => (
              <option key={i} value={i}>
                {t('input.game', { n: i + 1 })}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('texts.half')}>
          <select
            value={scope.half ?? ''}
            disabled={!m || scope.game === null}
            onChange={(e) => onChange({ ...scope, half: e.target.value === '' ? null : (Number(e.target.value) as 0 | 1), pick: 'chosen' })}
          >
            <option value="">{t('texts.wholeGame')}</option>
            <option value={0}>{t('input.half', { n: 1 })}</option>
            <option value={1}>{t('input.half', { n: 2 })}</option>
          </select>
        </Field>
        {m && scope.game !== null && scope.pick && (
          <div className="field pick-field">
            <span aria-hidden="true">&nbsp;</span>
            <PickTag source={scope.pick} />
          </div>
        )}
        <div className="field">
          <span id={langLabel}>{t('texts.lang')}</span>
          <div className="seg" role="group" aria-labelledby={langLabel}>
            {LANGS.map((l) => (
              <button key={l} type="button" className={scope.lang === l ? 'on' : ''} aria-pressed={scope.lang === l} onClick={() => onChange({ ...scope, lang: l })}>
                {l === 'en' ? 'EN' : '日本語'}
              </button>
            ))}
          </div>
        </div>
      </div>
      {sugg && (
        <div className="row wrap tight-row">
          <PickNow game={sugg.game} half={sugg.half} onUse={() => onChange({ ...scope, game: sugg.game, half: sugg.half, pick: sugg.reason })} />
        </div>
      )}
    </div>
  );
}

// ---------------- generated texts ----------------

/** One box per format whose level the scope reaches. */
function FormatBoxes({
  state,
  formats,
  scope,
  audience,
  opts,
  maxChars,
}: {
  state: TournamentState;
  formats: readonly TextFormat[];
  scope: TextScope;
  audience: TextAudience;
  opts: TextValueOptions;
  maxChars?: number;
}) {
  const { t, lang } = useI18n();
  const id = scope.matchupId!;
  const discordLimit = useDiscordLimit(id, maxChars);
  const limit = audience === 'participant' ? discordLimit : maxChars;
  const shown = formats.filter((f) => f.level === 'matchup' || (scope.game !== null && (f.level === 'game' || scope.half !== null)));
  if (!formats.length) return <p className="hint">{t('fmt.noneSetUp')}</p>;
  if (!shown.length) return <p className="hint">{t('fmt.noneForScope')}</p>;
  return (
    <>
      {shown.map((f) => {
        const gen = renderTextFormat(state, f, { matchupId: id, game: scope.game, half: scope.half }, scope.lang, audience, opts);
        const lines = gen ? gen.text.split('\n').length : 1;
        return (
          <GeneratedBox
            key={f.id}
            label={text(f.name, lang)}
            gen={gen}
            maxChars={limit}
            rows={Math.min(14, Math.max(3, lines + 1))}
            emptyHint={f.level === 'half' ? t('texts.noHalf') : undefined}
            discord={
              audience === 'participant'
                ? { matchupId: id, callKey: discordCallKey(f.id, scope.game, scope.half), label: text(f.name, lang) }
                : undefined
            }
          />
        );
      })}
    </>
  );
}

/**
 * Stream-audience texts generated from `state` — the head state for staff, the caster's DELAYED
 * state on the caster page (so posting them never spoils the stream).
 */
export function AudienceTexts({ state, scope, viewTs, maxChars }: { state: TournamentState; scope: TextScope; viewTs?: number; maxChars?: number }) {
  const { t } = useI18n();
  const id = scope.matchupId;
  if (!id || !state.matchups[id]) return <Empty>{t('input.selectMatchup')}</Empty>;
  return (
    <div className="stack">
      <FormatBoxes state={state} formats={audienceFormats(state)} scope={scope} audience="audience" opts={{ viewTs }} maxChars={maxChars} />
    </div>
  );
}

// ---------------- participants (private notes) ----------------

export function PrivateBadge() {
  const { t } = useI18n();
  return <span className="tag tag-private">{t('private.badge')}</span>;
}

const trimNotes = (p: PrivateMatchupInfo): PrivateMatchupInfo => {
  const out: PrivateMatchupInfo = {};
  if (p.startTime?.trim()) out.startTime = p.startTime.trim();
  if (p.lobby?.trim()) out.lobby = p.lobby.trim();
  if (p.note?.trim()) out.note = p.note.trim();
  return out;
};
const sameNotes = (a: PrivateMatchupInfo, b: PrivateMatchupInfo) =>
  (a.startTime ?? '') === (b.startTime ?? '') && (a.lobby ?? '') === (b.lobby ?? '') && (a.note ?? '') === (b.note ?? '');

/**
 * Staff only: participant matchup call from private notes (event footer + matchup notes), with an
 * editor for the matchup notes. `canEdit`: organizer/operator, or the inputter holding the claim.
 */
export function ParticipantTexts({ scope, canEdit, maxChars }: { scope: TextScope; canEdit: boolean; maxChars?: number }) {
  const { t } = useI18n();
  const s = useStream();
  const toast = useToast();
  const id = scope.matchupId;
  const saved = (id && s.privateInfo?.matchups[id]) || {};
  const [draft, setDraft] = useState<PrivateMatchupInfo>(saved);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  // Follow pushed changes (and matchup switches) until the user edits.
  useEffect(() => {
    if (!dirty) setDraft(saved);
  }, [id, s.privateInfo, dirty]);
  useEffect(() => setDirty(false), [id]);

  if (!id || !s.state.matchups[id]) return <Empty>{t('input.selectMatchup')}</Empty>;
  const available = s.privateInfo !== null;
  const edit = (patch: Partial<PrivateMatchupInfo>) => {
    setDirty(true);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const save = async () => {
    setBusy(true);
    try {
      s.setPrivateInfo(await s.api.putPrivateMatchup(id, trimNotes(draft)));
      setDirty(false);
      toast.push('success', t('private.saved'));
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  const ro = !canEdit || !available;
  return (
    <div className="stack">
      <Collapsible
        id="texts.matchupNotes"
        className="private-box"
        heading="h3"
        defaultOpen
        title={
          <>
            {t('private.matchupTitle')} <PrivateBadge />
          </>
        }
        extra={dirty && <span className="tag tag-warn">{t('private.dirty')}</span>}
      >
        {!available && <p className="hint">{t('private.unavailable')}</p>}
        {available && !canEdit && <p className="hint">{t('private.readOnly')}</p>}
        <div className="row wrap">
          <Field label={t('private.startTime')}>
            <input value={draft.startTime ?? ''} maxLength={40} readOnly={ro} placeholder="19:30" onChange={(e) => edit({ startTime: e.target.value })} />
          </Field>
          <Field label={t('private.lobby')} className="grow">
            <input value={draft.lobby ?? ''} maxLength={400} readOnly={ro} autoComplete="off" onChange={(e) => edit({ lobby: e.target.value })} />
          </Field>
        </div>
        <Field label={t('private.note')}>
          <textarea rows={2} value={draft.note ?? ''} maxLength={800} readOnly={ro} onChange={(e) => edit({ note: e.target.value })} />
        </Field>
        {!ro && (
          <div className="row">
            <button type="button" className="btn-primary btn-sm" disabled={!dirty || busy || sameNotes(trimNotes(draft), saved)} onClick={save}>
              {t('common.save')}
            </button>
            {dirty && (
              <button type="button" className="btn-sm btn-ghost" onClick={() => setDirty(false)}>
                {t('common.cancel')}
              </button>
            )}
            {dirty && <span className="muted small">{t('private.dirty')}</span>}
          </div>
        )}
      </Collapsible>
      <FormatBoxes
        state={s.state}
        formats={participantFormats(s.privateInfo?.event)}
        scope={scope}
        audience="participant"
        opts={{ viewTs: s.serverNow(), privateEvent: s.privateInfo?.event, privateMatchup: draft }}
        maxChars={maxChars}
      />
    </div>
  );
}

/** Organizer/operator: footer appended to every participant call (PUT /private/event). */
export function PrivateFooterEditor() {
  const { t } = useI18n();
  const s = useStream();
  const toast = useToast();
  const saved: I18nText = s.privateInfo?.event.participantFooter ?? { primary: '' };
  const [draft, setDraft] = useState<I18nText>(saved);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!dirty) setDraft(saved);
  }, [s.privateInfo, dirty]);
  if (!s.me || !canConfigure(s.me.role)) return null;
  const available = s.privateInfo !== null;
  const edit = (patch: Partial<I18nText>) => {
    setDirty(true);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const save = async () => {
    setBusy(true);
    try {
      const f: I18nText = { primary: draft.primary.trim() };
      if (draft.en?.trim()) f.en = draft.en.trim();
      if (draft.ja?.trim()) f.ja = draft.ja.trim();
      // PUT replaces all event notes: keep the participant formats.
      const { participantFooter: _old, ...rest } = s.privateInfo?.event ?? {};
      const body: PrivateEventInfo = f.primary || f.en || f.ja ? { ...rest, participantFooter: f } : rest;
      s.setPrivateInfo(await s.api.putPrivateEvent(body));
      setDirty(false);
      toast.push('success', t('private.saved'));
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  const area = (k: 'primary' | 'en' | 'ja', label: string): ReactNode => (
    <Field label={label} className="grow">
      <textarea rows={3} maxLength={2000} value={draft[k] ?? ''} readOnly={!available} onChange={(e) => edit({ [k]: e.target.value })} />
    </Field>
  );
  return (
    <Collapsible
      id="texts.participantFooter"
      heading="h3"
      title={
        <>
          {t('private.footer')} <PrivateBadge />
        </>
      }
      extra={dirty && <span className="tag tag-warn">{t('private.dirty')}</span>}
    >
      <p className="hint">{t('private.footerHint')}</p>
      {!available && <p className="hint">{t('private.unavailable')}</p>}
      <div className="i18n-areas">
        {area('primary', t('i18n.primary'))}
        {area('en', `${t('i18n.en')} (${t('common.optional')})`)}
        {area('ja', `${t('i18n.ja')} (${t('common.optional')})`)}
      </div>
      <div className="row">
        <button type="button" className="btn-primary btn-sm" disabled={!available || !dirty || busy} onClick={save}>
          {t('common.save')}
        </button>
        {dirty && (
          <button type="button" className="btn-sm btn-ghost" onClick={() => setDirty(false)}>
            {t('common.cancel')}
          </button>
        )}
      </div>
    </Collapsible>
  );
}

// ---------------- staff views ----------------

function useScope(initialMatchupId: string | null): [TextScope, (s: TextScope) => void] {
  const s = useStream();
  const { lang } = useI18n();
  const [scope, setScope] = useState<TextScope>(() => defaultScope(s.state, initialMatchupId, lang));
  return [scope, setScope];
}

/** Staff "Texts" tab (operator/organizer): participants + stream audience for any matchup. */
export function TextsTab() {
  const { t } = useI18n();
  const s = useStream();
  const [scope, setScope] = useScope(sortedMatchups(s.state).find((m) => m.live && !m.declaredWinner)?.id ?? null);
  const [max, setMax, maxChars] = useMaxChars();
  const canEdit = !!s.me && canConfigure(s.me.role);
  return (
    <div className="stack">
      <section className="card stack">
        <ScopePicker state={s.state} scope={scope} onChange={setScope} />
        <MaxCharsControl value={max} onChange={setMax} />
      </section>
      <div className="texts-grid">
        <section className="card stack">
          <h2>{t('texts.participants')}</h2>
          <p className="hint">{t('texts.participantsHint')}</p>
          <ParticipantTexts scope={scope} canEdit={canEdit} maxChars={maxChars} />
        </section>
        <section className="card stack">
          <h2>{t('texts.audience')}</h2>
          <p className="hint">{t('texts.audienceHint')}</p>
          <AudienceTexts state={s.state} scope={scope} viewTs={s.serverNow()} maxChars={maxChars} />
        </section>
      </div>
      <DiscordGroupSend lang={scope.lang} maxChars={maxChars} />
      <DiscordSettings />
      {canEdit && <FormatsSection scope={scope} />}
      <PrivateFooterEditor />
    </div>
  );
}

/** Organizer/operator: the exact wording of every text, per audience. Preview uses the scope above. */
function FormatsSection({ scope }: { scope: TextScope }) {
  const { t } = useI18n();
  const [audience, setAudience] = useState<TextAudience>('participant');
  const label = useId();
  return (
    <Collapsible id="texts.formats" title={t('fmt.title')}>
      <p className="hint">{t('fmt.hint')}</p>
      <details className="fmt-help">
        <summary>{t('fmt.syntaxTitle')}</summary>
        <ul className="small">
          <li>{t('fmt.syntax.placeholder')}</li>
          <li>{t('fmt.syntax.optional')}</li>
          <li>{t('fmt.syntax.flag')}</li>
          <li>{t('fmt.syntax.literal')}</li>
          <li>{t('fmt.syntax.scope')}</li>
        </ul>
      </details>
      <div className="row wrap">
        <span id={label}>{t('fmt.audience')}</span>
        <div className="seg" role="group" aria-labelledby={label}>
          {(['participant', 'audience'] as const).map((a) => (
            <button key={a} type="button" className={audience === a ? 'on' : ''} aria-pressed={audience === a} onClick={() => setAudience(a)}>
              {t(a === 'participant' ? 'texts.participants' : 'texts.audience')}
            </button>
          ))}
        </div>
      </div>
      <TextFormatsEditor key={audience} audience={audience} scope={scope} />
    </Collapsible>
  );
}

/** Collapsible texts panel inside the input console's matchup view. */
export function MatchupTextsPanel({ matchupId, canEditNotes }: { matchupId: string; canEditNotes: boolean }) {
  const { t } = useI18n();
  const s = useStream();
  const [scope, setScope] = useScope(matchupId);
  const [max, setMax, maxChars] = useMaxChars();
  return (
    <details className="card texts-panel">
      <summary>
        <h3>{t('texts.title')}</h3>
      </summary>
      <div className="stack">
        <ScopePicker state={s.state} scope={scope} onChange={setScope} pickMatchup={false} />
        <MaxCharsControl value={max} onChange={setMax} />
        <div className="texts-grid">
          <div className="stack">
            <h3>{t('texts.participants')}</h3>
            <ParticipantTexts scope={scope} canEdit={canEditNotes} maxChars={maxChars} />
          </div>
          <div className="stack">
            <h3>{t('texts.audience')}</h3>
            <AudienceTexts state={s.state} scope={scope} viewTs={s.serverNow()} maxChars={maxChars} />
          </div>
        </div>
      </div>
    </details>
  );
}
