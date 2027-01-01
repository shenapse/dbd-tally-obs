import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';
import {
  charCount,
  defaultFormats,
  formatLang,
  GAME_ITEM_PLACEHOLDERS,
  LANGS,
  placeholderCatalog,
  renderTextFormat,
  STAT_ITEM_PLACEHOLDERS,
  blankFormat,
  templateIssues,
  text,
  TEXT_LEVELS,
  TextFormatListSchema,
  TEXT_FORMATS_MAX,
  type Lang,
  type PlaceholderInfo,
  type TextAudience,
  type TextFormat,
  type TextFormatLang,
  type TextLevel,
} from '@dto/core';
import { useI18n, type MessageKey } from '../i18n';
import { useStream } from '../lib/streamContext';
import { useToast } from '../lib/toast';
import { Field, I18nTextField } from './common';
import { PrivateBadge, type TextScope } from './Texts';

const clone = <T,>(v: T): T => structuredClone(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Separators may hold newlines/tabs: shown as \n and \t in a one-line input. */
const showSep = (s: string) => s.replace(/\n/g, '\\n').replace(/\t/g, '\\t');
const readSep = (s: string) => s.replace(/\\n/g, '\n').replace(/\\t/g, '\t');

const LEVEL_KEY: Record<TextLevel, MessageKey> = { matchup: 'fmt.level.matchup', game: 'fmt.level.game', half: 'fmt.level.half' };

function newId(list: TextFormat[]): string {
  let id = `t${Date.now().toString(36)}`;
  while (list.some((f) => f.id === id)) id += 'x';
  return id;
}

/** The formats saved for an audience: the event's own, or the defaults (`isDefault`). */
function useSaved(audience: TextAudience): { saved: TextFormat[]; isDefault: boolean; available: boolean } {
  const s = useStream();
  if (audience === 'audience') {
    const own = s.state.audienceFormats;
    return { saved: own ?? [...defaultFormats('audience')], isDefault: !own, available: true };
  }
  const own = s.privateInfo?.event.participantFormats;
  return { saved: own ?? [...defaultFormats('participant')], isDefault: !own, available: s.privateInfo !== null };
}

/** Organizer/operator: edit the text formats of one audience, with a live preview for `scope`. */
export function TextFormatsEditor({ audience, scope }: { audience: TextAudience; scope: TextScope }) {
  const { t, lang: uiLang } = useI18n();
  const s = useStream();
  const toast = useToast();
  const { saved, isDefault, available } = useSaved(audience);
  const [draft, setDraft] = useState<TextFormat[]>(() => clone(saved));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const savedKey = JSON.stringify(saved);
  useEffect(() => {
    if (!dirty) setDraft(clone(saved));
  }, [savedKey, dirty]);

  const edit = (next: TextFormat[]) => {
    setDirty(true);
    setDraft(next);
  };
  const update = (i: number, f: TextFormat) => edit(draft.map((x, j) => (j === i ? f : x)));
  const move = (i: number, d: -1 | 1) => {
    const next = [...draft];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    edit(next);
  };

  const save = async () => {
    const parsed = TextFormatListSchema.safeParse(draft);
    if (!parsed.success) {
      toast.push('error', t('fmt.invalid', { msg: parsed.error.issues[0]?.message ?? '' }));
      return;
    }
    // Identical to the built-in defaults: store "defaults", so later improvements to them apply.
    const formats = same(draft, defaultFormats(audience)) ? null : draft;
    setBusy(true);
    try {
      if (audience === 'audience') {
        if (!(await s.append([{ type: 'texts.set', payload: { formats } }]))) return;
      } else {
        const { participantFormats: _old, ...rest } = s.privateInfo?.event ?? {};
        s.setPrivateInfo(await s.api.putPrivateEvent(formats ? { ...rest, participantFormats: formats } : rest));
      }
      setDirty(false);
      toast.push('success', t('fmt.saved'));
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      {audience === 'participant' && !available && <p className="hint">{t('private.unavailable')}</p>}
      <p className="hint">
        {isDefault && !dirty ? t('fmt.usingDefaults') : t('fmt.custom')} {audience === 'participant' && <PrivateBadge />}
      </p>
      <ol className="fmt-list">
        {draft.map((f, i) => (
          <li key={f.id} className="fmt-item">
            <div className="fmt-item-head">
              <button type="button" className="btn-ghost fmt-toggle" aria-expanded={open === f.id} onClick={() => setOpen(open === f.id ? null : f.id)}>
                {open === f.id ? '▾' : '▸'} {text(f.name, uiLang) || '—'}
              </button>
              <span className="tag">{t(LEVEL_KEY[f.level])}</span>
              <div className="row tight">
                <button type="button" className="btn-sm btn-ghost" disabled={i === 0} aria-label={t('fmt.moveUp')} onClick={() => move(i, -1)}>
                  ↑
                </button>
                <button type="button" className="btn-sm btn-ghost" disabled={i === draft.length - 1} aria-label={t('fmt.moveDown')} onClick={() => move(i, 1)}>
                  ↓
                </button>
                <button
                  type="button"
                  className="btn-sm btn-ghost"
                  onClick={() => {
                    if (confirm(t('fmt.deleteConfirm', { name: text(f.name, uiLang) }))) edit(draft.filter((_, j) => j !== i));
                  }}
                >
                  {t('common.delete')}
                </button>
              </div>
            </div>
            {open === f.id && <FormatEditor format={f} audience={audience} scope={scope} onChange={(nf) => update(i, nf)} />}
          </li>
        ))}
      </ol>
      {draft.length === 0 && <p className="hint">{t('fmt.empty')}</p>}
      <div className="row wrap">
        <button
          type="button"
          className="btn-sm"
          disabled={draft.length >= TEXT_FORMATS_MAX}
          onClick={() => {
            const f = blankFormat(newId(draft), 'matchup');
            edit([...draft, f]);
            setOpen(f.id);
          }}
        >
          {t('fmt.add')}
        </button>
        <button
          type="button"
          className="btn-sm btn-ghost"
          onClick={() => {
            if (confirm(t('fmt.resetConfirm'))) edit(clone([...defaultFormats(audience)]));
          }}
        >
          {t('fmt.resetDefaults')}
        </button>
        <span className="grow" />
        {dirty && <span className="muted small">{t('private.dirty')}</span>}
        {dirty && (
          <button type="button" className="btn-sm btn-ghost" onClick={() => setDirty(false)}>
            {t('common.cancel')}
          </button>
        )}
        <button type="button" className="btn-primary btn-sm" disabled={!dirty || busy || !available} onClick={save}>
          {t('common.save')}
        </button>
      </div>
    </div>
  );
}

type Slot = 'full' | 'short';

function FormatEditor({
  format: f,
  audience,
  scope,
  onChange,
}: {
  format: TextFormat;
  audience: TextAudience;
  scope: TextScope;
  onChange: (f: TextFormat) => void;
}) {
  const { t } = useI18n();
  const s = useStream();
  const [lang, setLang] = useState<Lang>(scope.lang);
  const langLabel = useId();
  const refs = { full: useRef<HTMLTextAreaElement>(null), short: useRef<HTMLTextAreaElement>(null) };
  const [focus, setFocus] = useState<Slot>('full');
  const catalog = useMemo(() => placeholderCatalog(s.state, audience), [s.state, s.version, audience]);
  const known = useMemo(() => new Set(catalog.map((p) => p.name)), [catalog]);
  const privateNames = useMemo(() => new Set(placeholderCatalog(s.state, 'participant').filter((p) => p.participantOnly).map((p) => p.name)), [s.state, s.version]);
  const own = f[lang];
  const other: Lang = lang === 'en' ? 'ja' : 'en';
  const L = own ?? formatLang(f, lang)!;

  const setL = (patch: Partial<TextFormatLang>) => onChange({ ...f, [lang]: { ...L, ...patch } });

  /** Insert at the cursor of the last focused template (or wrap the selection in [[ ]]). */
  const insert = (before: string, after = '') => {
    const el = refs[focus].current;
    const cur = (focus === 'full' ? L.full : L.short) ?? '';
    const a = el?.selectionStart ?? cur.length;
    const b = el?.selectionEnd ?? cur.length;
    const next = cur.slice(0, a) + before + cur.slice(a, b) + after + cur.slice(b);
    setL({ [focus]: next });
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const pos = b + before.length + after.length;
      el.setSelectionRange(after ? a : pos, after ? pos : pos);
    });
  };

  const problems = (src: string | undefined, allowed?: readonly string[]): string[] => {
    if (!src) return [];
    const iss = templateIssues(src);
    const out: string[] = [];
    for (const n of iss.names) {
      const ok = allowed ? allowed.includes(n) : known.has(n);
      if (ok) continue;
      out.push(!allowed && privateNames.has(n) ? t('fmt.issue.private', { name: `{${n}}` }) : t('fmt.issue.unknown', { name: `{${n}}` }));
    }
    if (iss.unclosed) out.push(t('fmt.issue.unclosed', { n: iss.unclosed }));
    if (iss.stray) out.push(t('fmt.issue.stray', { n: iss.stray }));
    return out;
  };

  const preview = useMemo(() => {
    if (!scope.matchupId) return null;
    return renderTextFormat(s.state, f, { matchupId: scope.matchupId, game: scope.game, half: scope.half }, lang, audience, {
      viewTs: s.serverNow(),
      privateEvent: s.privateInfo?.event,
      privateMatchup: s.privateInfo?.matchups[scope.matchupId],
    });
  }, [s.state, s.privateInfo, f, scope, lang, audience]);

  const groups: [TextLevel, PlaceholderInfo[]][] = TEXT_LEVELS.map((lv) => [lv, catalog.filter((p) => p.level === lv)]);

  return (
    <div className="fmt-editor stack">
      <div className="row wrap">
        <div className="grow">
          <I18nTextField label={t('fmt.name')} value={f.name} onChange={(name) => onChange({ ...f, name })} />
        </div>
        <Field label={t('fmt.level')}>
          <select value={f.level} onChange={(e) => onChange({ ...f, level: e.target.value as TextLevel })}>
            {TEXT_LEVELS.map((lv) => (
              <option key={lv} value={lv}>
                {t(LEVEL_KEY[lv])}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <p className="hint">{t('fmt.levelHint')}</p>

      <div className="row wrap">
        <span id={langLabel}>{t('fmt.wording')}</span>
        <div className="seg" role="group" aria-labelledby={langLabel}>
          {LANGS.map((l) => (
            <button key={l} type="button" className={lang === l ? 'on' : ''} aria-pressed={lang === l} onClick={() => setLang(l)}>
              {l === 'en' ? 'EN' : '日本語'}
              {!f[l] && ' *'}
            </button>
          ))}
        </div>
        {own && f[other] && (
          <button type="button" className="btn-sm btn-ghost" onClick={() => onChange({ ...f, [lang]: undefined })}>
            {t('fmt.removeLang')}
          </button>
        )}
      </div>
      {!own ? (
        <div className="stack">
          <p className="hint">{t('fmt.noLang', { other: other === 'en' ? 'EN' : '日本語' })}</p>
          <div>
            <button type="button" className="btn-sm" onClick={() => onChange({ ...f, [lang]: clone(L) })}>
              {t('fmt.addLang')}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="fmt-chips" aria-label={t('fmt.placeholders')}>
            <span className="muted small">{t('fmt.insertHint')}</span>
            <button type="button" className="chip chip-btn" title={t('fmt.optionalHint')} onClick={() => insert('[[', ']]')}>
              [[ … ]]
            </button>
            {groups.map(([lv, ps]) => (
              <div key={lv} className="fmt-chip-group">
                <span className="small muted">{t(LEVEL_KEY[lv])}</span>
                {ps.map((p) => (
                  <button key={p.name} type="button" className={`chip chip-btn${p.flag ? ' chip-flag' : ''}`} title={placeholderHint(t, p, lang)} onClick={() => insert(`{${p.name}}`)}>
                    {`{${p.name}}`}
                  </button>
                ))}
              </div>
            ))}
          </div>
          <TemplateArea
            label={t('fmt.full')}
            value={L.full}
            rows={Math.min(16, Math.max(4, L.full.split('\n').length + 1))}
            areaRef={refs.full}
            onFocus={() => setFocus('full')}
            onChange={(full) => setL({ full })}
            problems={problems(L.full)}
          />
          <TemplateArea
            label={t('fmt.short')}
            hint={t('fmt.shortHint')}
            value={L.short ?? ''}
            rows={2}
            areaRef={refs.short}
            onFocus={() => setFocus('short')}
            onChange={(v) => setL({ short: v || undefined })}
            problems={problems(L.short)}
          />
          <fieldset className="fmt-lists">
            <legend>{t('fmt.lists')}</legend>
            <p className="hint">{t('fmt.listsHint')}</p>
            <div className="fmt-list-grid">
              <ItemField label={t('fmt.statItem')} value={L.statItem} onChange={(statItem) => setL({ statItem })} problems={problems(L.statItem, STAT_ITEM_PLACEHOLDERS)} />
              <SepField label={t('fmt.statSep')} value={L.statSep} onChange={(statSep) => setL({ statSep })} />
              <ItemField
                label={t('fmt.shortStatItem')}
                value={L.shortStatItem ?? ''}
                placeholder={L.statItem}
                onChange={(v) => setL({ shortStatItem: v || undefined })}
                problems={problems(L.shortStatItem, STAT_ITEM_PLACEHOLDERS)}
              />
              <SepField label={t('fmt.shortStatSep')} value={L.shortStatSep ?? ''} placeholder={showSep(L.statSep)} onChange={(v) => setL({ shortStatSep: v || undefined })} />
              <ItemField label={t('fmt.gameItem')} value={L.gameItem} onChange={(gameItem) => setL({ gameItem })} problems={problems(L.gameItem, GAME_ITEM_PLACEHOLDERS)} />
              <SepField label={t('fmt.gameSep')} value={L.gameSep} onChange={(gameSep) => setL({ gameSep })} />
              <SepField label={t('fmt.playerSep')} value={L.playerSep} onChange={(playerSep) => setL({ playerSep })} />
            </div>
            <p className="hint">
              {t('fmt.statItemHint')} {t('fmt.gameItemHint')} {t('fmt.sepHint')}
            </p>
          </fieldset>
        </>
      )}

      <div className="fmt-preview stack">
        <span className="field-label">{t('fmt.preview', { lang: lang === 'en' ? 'EN' : '日本語' })}</span>
        {!preview ? (
          <p className="hint">{t('fmt.previewNone')}</p>
        ) : (
          <>
            <pre className="fmt-preview-text">{preview.text}</pre>
            <span className="muted small">{t('texts.count', { n: charCount(preview.text) })}</span>
            {L.short?.trim() && (
              <>
                <span className="field-label">{t('fmt.short')}</span>
                <pre className="fmt-preview-text">{preview.compact}</pre>
                <span className="muted small">{t('texts.count', { n: charCount(preview.compact) })}</span>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function placeholderHint(t: ReturnType<typeof useI18n>['t'], p: PlaceholderInfo, lang: Lang): string {
  if (p.metric) {
    const who = p.name[0];
    const key: MessageKey = who === 'A' ? 'fmt.ph.metricA' : who === 'B' ? 'fmt.ph.metricB' : who === 'K' ? 'fmt.ph.metricK' : 'fmt.ph.metricS';
    const hint = t(key, { metric: text(p.metric.label, lang) });
    return p.stageOnly ? `${hint} ${t('fmt.ph.stageOnly')}` : hint;
  }
  return t(`fmt.ph.${p.name}` as MessageKey);
}

function Problems({ list }: { list: string[] }) {
  if (!list.length) return null;
  return (
    <ul className="fmt-problems small" role="status">
      {list.map((p) => (
        <li key={p}>{p}</li>
      ))}
    </ul>
  );
}

function TemplateArea({
  label,
  hint,
  value,
  rows,
  areaRef,
  onFocus,
  onChange,
  problems,
}: {
  label: string;
  hint?: string;
  value: string;
  rows: number;
  areaRef: RefObject<HTMLTextAreaElement | null>;
  onFocus: () => void;
  onChange: (v: string) => void;
  problems: string[];
}) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <textarea id={id} ref={areaRef} className="mono" rows={rows} maxLength={2000} spellCheck={false} value={value} onFocus={onFocus} onChange={(e) => onChange(e.target.value)} />
      {hint && <span className="hint">{hint}</span>}
      <Problems list={problems} />
    </div>
  );
}

function ItemField({ label, value, placeholder, onChange, problems }: { label: string; value: string; placeholder?: string; onChange: (v: string) => void; problems: string[] }) {
  return (
    <div>
      <Field label={label}>
        <input className="mono" value={value} placeholder={placeholder} maxLength={400} spellCheck={false} onChange={(e) => onChange(e.target.value)} />
      </Field>
      <Problems list={problems} />
    </div>
  );
}

function SepField({ label, value, placeholder, onChange }: { label: string; value: string; placeholder?: string; onChange: (v: string) => void }) {
  return (
    <Field label={label}>
      <input className="mono" value={showSep(value)} placeholder={placeholder} maxLength={40} spellCheck={false} onChange={(e) => onChange(readSep(e.target.value))} />
    </Field>
  );
}
