import { useEffect, useState } from 'react';
import {
  groupsOfStage,
  LANGS,
  matchupContext,
  overlayUrl,
  SCENES,
  sortedMatchups,
  sortedStages,
  text,
  type CasterPatchRequest,
  type CasterResponse,
  type CasterState,
  type CasterStepRequest,
} from '@dto/core';
import { useI18n } from '../i18n';
import { ApiError } from '../lib/api';
import { matchupTitle } from '../lib/format';
import { useStream } from '../lib/streamContext';
import { useToast } from '../lib/toast';
import { Field, UrlBox } from '../components/common';
import { EventPage } from '../components/EventPage';
import { LiveOverlay } from '../overlay/LiveOverlay';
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

  useEffect(() => {
    if (cs) setDelayInput(String(cs.delayMs / 1000));
  }, [cs?.delayMs]);

  if (!c || !cs) return <p className="muted padded">{t('common.loading')}</p>;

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

  const showAll = () => {
    if (confirm(t('caster.confirmShowAll'))) void step({ count: 'all', confirm: true });
  };

  const matchups = sortedMatchups(s.state);
  const stages = sortedStages(s.state);
  const url = overlayUrl(location.origin, s.eventId, s.token);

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
            <div className="seg wrap">
              {SCENES.map((sc) => (
                <button key={sc} type="button" className={cs.scene === sc ? 'on' : ''} onClick={() => patch({ scene: sc })}>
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
              <div className="seg">
                {LANGS.map((l) => (
                  <button key={l} type="button" className={cs.lang === l ? 'on' : ''} onClick={() => patch({ lang: l })}>
                    {l === 'en' ? 'EN' : '日本語'}
                  </button>
                ))}
              </div>
            </div>
            <div className="field">
              <span>{t('caster.visible')}</span>
              <div className="seg">
                <button type="button" className={cs.visible ? 'on' : ''} onClick={() => patch({ visible: true })}>
                  {t('common.yes')}
                </button>
                <button type="button" className={!cs.visible ? 'on' : ''} onClick={() => patch({ visible: false })}>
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
              <div className="seg">
                <button type="button" className={cs.mode === 'follow' ? 'on' : ''} onClick={() => patch({ mode: 'follow' })}>
                  {t('caster.follow')}
                </button>
                <button type="button" className={cs.mode === 'hold' ? 'on' : ''} onClick={() => patch({ mode: 'hold' })}>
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

        <section className="card">
          <UrlBox label={t('caster.overlayUrl')} url={url} />
        </section>
      </div>

      <div className="caster-preview">
        <div className="row between">
          <h3>{t('caster.preview')}</h3>
          {!cs.visible && <span className="tag tag-warn">{t('caster.hidden')}</span>}
        </div>
        <div className="preview-box">
          <LiveOverlay stream={s} forceVisible />
        </div>
      </div>
    </div>
  );
}
