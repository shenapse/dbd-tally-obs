import { useEffect, useId, useRef, useState } from 'react';
import {
  defaultLayout,
  groupsOfStage,
  LANGS,
  matchupContext,
  OVERLAY_ANCHORS,
  overlayUrl,
  SCENES,
  sortedMatchups,
  sortedStages,
  text,
  type CasterPatchRequest,
  type CasterResponse,
  type CasterState,
  type CasterStepRequest,
  type OverlayAnchor,
  type OverlayLayout,
} from '@dto/core';
import { useI18n } from '../i18n';
import { ApiError } from '../lib/api';
import { matchupTitle } from '../lib/format';
import { useStream } from '../lib/streamContext';
import { useToast } from '../lib/toast';
import { Field, UrlBox } from '../components/common';
import { EventPage } from '../components/EventPage';
import { AudienceTexts, defaultScope, MaxCharsControl, ScopePicker, useMaxChars, type TextScope } from '../components/Texts';
import { downloadDataUrl, pngFileName, renderScenePng, type PngBackdrop } from '../overlay/exportPng';
import { downloadCustomTemplate } from '../overlay/customTemplate';
import { LiveOverlay, viewTime } from '../overlay/LiveOverlay';
import '../overlay/overlay.css';

export function CasterPage() {
  const { t } = useI18n();
  return (
    <EventPage title={t('caster.title')} allowed={['caster']}>
      {() => <CasterControls />}
    </EventPage>
  );
}

function CasterControls() {
  const { t, lang } = useI18n();
  const s = useStream();
  const toast = useToast();
  const c = s.caster;
  const cs = c?.state;
  const [delayInput, setDelayInput] = useState('');
  /** Unsaved layout while the caster drags a control (shown in the preview immediately). */
  const [layoutDraft, setLayoutDraft] = useState<OverlayLayout | null>(null);
  const layoutTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const layoutSeq = useRef(0);

  useEffect(() => {
    if (cs) setDelayInput(String(cs.delayMs / 1000));
  }, [cs?.delayMs]);
  useEffect(() => () => {
    if (layoutTimer.current) clearTimeout(layoutTimer.current);
  }, []);

  if (!c || !cs) return <p className="muted padded">{t('common.loading')}</p>;
  const layout = layoutDraft ?? cs.layout ?? defaultLayout();
  /** What the overlay shows (with any unsaved layout): the preview, the texts and the PNG use it. */
  const shown: CasterState = { ...cs, layout };

  /** Run a caster mutation; on 409 confirm_required ask and retry with confirm:true. */
  const withConfirm = async <B extends { confirm?: boolean }>(
    call: (b: B) => Promise<CasterResponse>,
    body: B,
    question: string,
  ) => {
    try {
      s.setCaster(await call(body));
    } catch (e) {
      if (e instanceof ApiError && e.code === 'confirm_required' && !body.confirm) {
        if (confirm(question)) {
          try {
            s.setCaster(await call({ ...body, confirm: true }));
          } catch (e2) {
            toast.error(e2);
          }
        }
      } else toast.error(e);
    }
  };

  const patch = (p: Partial<CasterState>, confirmFlag?: boolean, question = t('caster.confirmStep')) =>
    withConfirm<CasterPatchRequest>((b) => s.api.patchCaster(b), { patch: p, ...(confirmFlag ? { confirm: true } : {}) }, question);

  const step = (body: CasterStepRequest) => withConfirm<CasterStepRequest>((b) => s.api.stepCaster(b), body, t('caster.confirmStep'));

  const applyDelay = () => {
    const sec = Number(delayInput);
    if (!Number.isFinite(sec) || sec < 0) return;
    const ms = Math.round(sec * 1000);
    if (ms === cs.delayMs) return;
    const question = t('caster.confirmLower', { from: cs.delayMs / 1000, to: sec });
    if (ms < cs.delayMs) {
      if (!confirm(question)) {
        setDelayInput(String(cs.delayMs / 1000));
        return;
      }
      void patch({ delayMs: ms }, true, question);
    } else void patch({ delayMs: ms }, false, question);
  };

  /** Debounced PATCH {layout}; the preview follows the draft at once. */
  const changeLayout = (p: Partial<OverlayLayout>) => {
    const next = { ...layout, ...p };
    setLayoutDraft(next);
    if (layoutTimer.current) clearTimeout(layoutTimer.current);
    const seq = ++layoutSeq.current;
    layoutTimer.current = setTimeout(async () => {
      layoutTimer.current = null;
      try {
        s.setCaster(await s.api.patchCaster({ patch: { layout: next } }));
      } catch (e) {
        toast.error(e);
      }
      if (seq === layoutSeq.current) setLayoutDraft(null);
    }, 300);
  };

  const showAll = () => {
    if (confirm(t('caster.confirmShowAll'))) void step({ count: 'all', confirm: true });
  };

  const matchups = sortedMatchups(s.state);
  const stages = sortedStages(s.state);

  return (
    <div className="caster">
      <div className="caster-controls stack">
        {c.ahead && <div className="ahead-badge">{t('caster.ahead')}</div>}
        <p className="hint">{t('caster.delayedNote')}</p>

        <section className="card stack">
          <Field label={t('caster.matchup')}>
            <select value={cs.matchupId ?? ''} onChange={(e) => patch({ matchupId: e.target.value || null })}>
              <option value="">{t('caster.noMatchup')}</option>
              {matchups.map((m) => (
                <option key={m.id} value={m.id}>
                  {matchupContext(s.state, m, lang)} — {matchupTitle(s.state, m, lang, t('common.tbd'))}
                </option>
              ))}
            </select>
          </Field>
          <div className="field">
            <span>{t('caster.scene')}</span>
            <div className="seg wrap" role="group" aria-label={t('caster.scene')}>
              {SCENES.map((sc) => (
                <button key={sc} type="button" className={cs.scene === sc ? 'on' : ''} aria-pressed={cs.scene === sc} onClick={() => patch({ scene: sc })}>
                  {t(`scene.${sc}`)}
                </button>
              ))}
            </div>
          </div>
          {(cs.scene === 'groupTable' || cs.scene === 'bracket') && (
            <Field label={t('caster.focus')}>
              <select value={cs.focusId ?? ''} onChange={(e) => patch({ focusId: e.target.value || null })}>
                <option value="">{t('caster.matchup')}</option>
                {stages.map((st) => (
                  <optgroup key={st.id} label={text(st.label, lang)}>
                    <option value={st.id}>{text(st.label, lang)}</option>
                    {groupsOfStage(s.state, st.id).map((g) => (
                      <option key={g.id} value={g.id}>
                        {text(st.label, lang)} / {text(g.label, lang)}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </Field>
          )}
          <div className="row wrap">
            <div className="field">
              <span>{t('caster.lang')}</span>
              <div className="seg" role="group" aria-label={t('caster.lang')}>
                {LANGS.map((l) => (
                  <button key={l} type="button" className={cs.lang === l ? 'on' : ''} aria-pressed={cs.lang === l} onClick={() => patch({ lang: l })}>
                    {l === 'en' ? 'EN' : '日本語'}
                  </button>
                ))}
              </div>
            </div>
            <div className="field">
              <span>{t('caster.visible')}</span>
              <div className="seg" role="group" aria-label={t('caster.visible')}>
                <button type="button" className={cs.visible ? 'on' : ''} aria-pressed={cs.visible} onClick={() => patch({ visible: true })}>
                  {t('common.yes')}
                </button>
                <button type="button" className={!cs.visible ? 'on' : ''} aria-pressed={!cs.visible} onClick={() => patch({ visible: false })}>
                  {t('common.no')}
                </button>
              </div>
            </div>
          </div>
        </section>

        <section className="card stack">
          <div className="row wrap">
            <Field label={t('caster.delay')}>
              <div className="row tight">
                <input type="number" min={0} max={1800} step={1} value={delayInput} onChange={(e) => setDelayInput(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && applyDelay()} />
                <button type="button" onClick={applyDelay} disabled={Number(delayInput) * 1000 === cs.delayMs}>
                  {t('common.apply')}
                </button>
              </div>
            </Field>
            <div className="field">
              <span>{t('caster.mode')}</span>
              <div className="seg" role="group" aria-label={t('caster.mode')}>
                <button type="button" className={cs.mode === 'follow' ? 'on' : ''} aria-pressed={cs.mode === 'follow'} onClick={() => patch({ mode: 'follow' })}>
                  {t('caster.follow')}
                </button>
                <button type="button" className={cs.mode === 'hold' ? 'on' : ''} aria-pressed={cs.mode === 'hold'} onClick={() => patch({ mode: 'hold' })}>
                  {t('caster.hold')}
                </button>
              </div>
            </div>
          </div>
          <div className="row wrap">
            <button type="button" onClick={() => step({ count: 1 })}>
              {t('caster.step')}
            </button>
            <button type="button" className="btn-danger" onClick={showAll}>
              {t('caster.showAll')}
            </button>
            <span className="muted small">{t('caster.cursor', { cursor: c.cursor })}</span>
          </div>
        </section>

        <LayoutControls layout={layout} onChange={changeLayout} compactScene={cs.scene === 'scoreboard'} />

        <PngExport shown={shown} />

        <OverlaySources />

        <CasterTexts shown={shown} />
      </div>

      <div className="caster-preview">
        <div className="row between">
          <h3>{t('caster.preview')}</h3>
          {!cs.visible && <span className="tag tag-warn">{t('caster.hidden')}</span>}
        </div>
        <div className="preview-box">
          <LiveOverlay stream={s} forceVisible override={layoutDraft ? { layout: layoutDraft } : undefined} />
        </div>
      </div>
    </div>
  );
}

const ANCHOR_GLYPH: Record<OverlayAnchor, string> = {
  'top-left': '↖',
  'top-center': '↑',
  'top-right': '↗',
  'bottom-left': '↙',
  'bottom-center': '↓',
  'bottom-right': '↘',
};

/** Placement of compact scenes (scoreboard): anchor, offsets and scale → PATCH /caster {layout}. */
function LayoutControls({ layout, onChange, compactScene }: { layout: OverlayLayout; onChange: (p: Partial<OverlayLayout>) => void; compactScene: boolean }) {
  const { t } = useI18n();
  const anchorLabel = useId();
  const num = (k: 'offsetX' | 'offsetY' | 'scale', min: number, max: number, step: number, label: string, unit: string) => {
    const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v)));
    return (
      <div className="field layout-num">
        <span>
          {label} <span className="muted">({unit})</span>
        </span>
        <div className="row tight">
          <input type="range" min={min} max={max} step={step} value={layout[k]} aria-label={label} onChange={(e) => onChange({ [k]: clamp(Number(e.target.value)) })} />
          <input
            type="number"
            min={min}
            max={max}
            step={step}
            value={layout[k]}
            aria-label={`${label} (${unit})`}
            onChange={(e) => Number.isFinite(Number(e.target.value)) && e.target.value !== '' && onChange({ [k]: clamp(Number(e.target.value)) })}
          />
        </div>
      </div>
    );
  };
  return (
    <section className="card stack">
      <h3>{t('layout.title')}</h3>
      <p className="hint">{t('layout.hint')}</p>
      {!compactScene && <p className="hint">{t('layout.fullFrame')}</p>}
      <div className="row wrap layout-row">
        <div className="field">
          <span id={anchorLabel}>{t('layout.anchor')}</span>
          <div className="anchor-grid" role="group" aria-labelledby={anchorLabel}>
            {OVERLAY_ANCHORS.map((a) => (
              <button
                key={a}
                type="button"
                className={layout.anchor === a ? 'on' : ''}
                aria-pressed={layout.anchor === a}
                aria-label={t(`layout.anchor.${a}`)}
                title={t(`layout.anchor.${a}`)}
                onClick={() => onChange({ anchor: a })}
              >
                <span aria-hidden="true">{ANCHOR_GLYPH[a]}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="stack grow">
          {num('offsetX', 0, 400, 1, t('layout.offsetX'), 'px')}
          {num('offsetY', 0, 400, 1, t('layout.offsetY'), 'px')}
          {num('scale', 50, 150, 1, t('layout.scale'), '%')}
        </div>
      </div>
      <div>
        <button type="button" className="btn-sm btn-ghost" onClick={() => onChange(defaultLayout())}>
          {t('layout.reset')}
        </button>
      </div>
    </section>
  );
}

/** "Save PNG": the selected scene at 1920×1080 from the caster's delayed state (exactly what the overlay shows). */
function PngExport({ shown }: { shown: CasterState }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const toast = useToast();
  const [backdrop, setBackdrop] = useState<PngBackdrop>('transparent');
  const [busy, setBusy] = useState(false);
  const name = useId();
  const save = async () => {
    setBusy(true);
    try {
      const url = await renderScenePng(s.state, shown, viewTime(s.state, shown, s.serverNow()), backdrop);
      downloadDataUrl(url, pngFileName(s.state, shown, lang));
      toast.push('success', t('png.saved'));
    } catch (e) {
      toast.push('error', t('png.failed', { error: e instanceof Error ? e.message : String(e) }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack">
      <h3>{t('png.title')}</h3>
      <p className="hint">{t('png.hint')}</p>
      <fieldset className="plain-fieldset">
        <legend className="field-label">{t('png.backdrop')}</legend>
        <div className="checks">
          {(['transparent', 'solid'] as const).map((b) => (
            <label key={b} className="check">
              <input type="radio" name={name} value={b} checked={backdrop === b} onChange={() => setBackdrop(b)} />
              {t(`png.${b}`)}
            </label>
          ))}
        </div>
      </fieldset>
      <div>
        <button type="button" className="btn-primary" onClick={save} disabled={busy} aria-busy={busy}>
          {busy ? t('png.rendering') : t('png.save')}
        </button>
      </div>
    </section>
  );
}

/**
 * Stream-audience texts from the caster's DELAYED state: a chat moderator can post them without
 * spoiling the stream. Participant (private) texts never exist on this page.
 */
function CasterTexts({ shown }: { shown: CasterState }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const [scope, setScope] = useState<TextScope>(() => defaultScope(s.state, shown.matchupId, lang));
  const [max, setMax, maxChars] = useMaxChars();
  // Follow the on-air matchup when the caster switches it.
  useEffect(() => {
    setScope((sc) => defaultScope(s.state, shown.matchupId, sc.lang));
  }, [shown.matchupId]);
  return (
    <section className="card stack">
      <h3>{t('texts.audience')}</h3>
      <p className="hint">{t('texts.casterHint')}</p>
      <ScopePicker state={s.state} scope={scope} onChange={setScope} />
      <MaxCharsControl value={max} onChange={setMax} />
      <AudienceTexts state={s.state} scope={scope} viewTs={viewTime(s.state, shown, s.serverNow())} maxChars={maxChars} />
    </section>
  );
}

/**
 * What goes into OBS: the overlay URL (the caster link's own token, or one made on request for a
 * logged-in caster) and the template for a custom overlay, which always gets a read-only token.
 */
function OverlaySources() {
  const { t } = useI18n();
  const s = useStream();
  const toast = useToast();
  const [readToken, setReadToken] = useState<string | null>(null);
  const urlToken = s.token ?? readToken;

  /** A new read-only token (it replaces the last one), or null if declined or failed. */
  const make = async (question: string): Promise<string | null> => {
    if (!confirm(question)) return null;
    try {
      const { token } = await s.api.overlayToken();
      setReadToken(token);
      return token;
    } catch (e) {
      toast.error(e);
      return null;
    }
  };
  const download = async () => {
    const token = readToken ?? (await make(t(s.token === null ? 'caster.overlayConfirm' : 'custom.confirm')));
    if (token) downloadCustomTemplate(s.eventId, token);
  };

  return (
    <>
      <section className="card stack">
        {urlToken !== null ? (
          <>
            <UrlBox label={t('caster.overlayUrl')} url={overlayUrl(location.origin, s.eventId, urlToken)} />
            {s.token === null && <p className="hint">{t('caster.overlayOnce')}</p>}
          </>
        ) : (
          <>
            <h3>{t('caster.overlayUrl')}</h3>
            <p className="hint">{t('caster.overlayHint')}</p>
            <div>
              <button type="button" onClick={() => void make(t('caster.overlayConfirm'))}>
                {t('caster.overlayMake')}
              </button>
            </div>
          </>
        )}
      </section>
      <section className="card stack">
        <h3>{t('custom.title')}</h3>
        <p className="hint">{t('custom.casterHint')}</p>
        <p className="hint">{t('custom.secret')}</p>
        <div className="row wrap">
          <button type="button" onClick={() => void download()}>
            {t('custom.download')}
          </button>
          <a href="/docs/api" target="_blank" rel="noreferrer" className="small">
            {t('links.apiDocs')} ↗
          </a>
        </div>
      </section>
    </>
  );
}
