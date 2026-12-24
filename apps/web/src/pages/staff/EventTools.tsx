import { useState, type FormEvent } from 'react';
import {
  DELETE_GRACE_DAYS,
  linkUrl,
  rolePagePath,
  text,
  REHEARSAL_DEFAULT_TTL_HOURS,
  REHEARSAL_MAX_TTL_HOURS,
  type I18nText,
  type RehearsalResponse,
} from '@dto/core';
import { translate, useI18n } from '../../i18n';
import { cleanI18n, fmtDateTime } from '../../lib/format';
import { useStream } from '../../lib/streamContext';
import { useToast } from '../../lib/toast';
import { Field, I18nTextField, UrlBox } from '../../components/common';
import { LinkUrls } from '../../components/LinkUrls';

const MAX_NAME = 120;
const clip = (s: string) => s.slice(0, MAX_NAME);

/** Default rehearsal name: the source name with a "[Rehearsal]" / "[リハーサル]" prefix per language. */
export function rehearsalName(name: I18nText): I18nText {
  const en = translate('en', 'rehearsal.prefix');
  const ja = translate('ja', 'rehearsal.prefix');
  return {
    primary: clip(`${en} ${name.primary}`),
    en: clip(`${en} ${name.en ?? name.primary}`),
    ja: clip(`${ja} ${name.ja ?? name.primary}`),
  };
}

/** Organizer: sandbox copy of the event structure (POST /rehearsal). */
export function RehearsalPanel() {
  const { t, lang } = useI18n();
  const s = useStream();
  const toast = useToast();
  const [name, setName] = useState<I18nText>(() => rehearsalName(s.state.config.name));
  const [copyLinks, setCopyLinks] = useState(true);
  const [includeOverrides, setIncludeOverrides] = useState(false);
  const [ttl, setTtl] = useState(REHEARSAL_DEFAULT_TTL_HOURS);
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<RehearsalResponse | null>(null);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const ttlHours = Math.min(REHEARSAL_MAX_TTL_HOURS, Math.max(1, Math.round(ttl)));
      setRes(await s.api.rehearsal({ name: cleanI18n(name), copyLinks, includeOverrides, ttlHours }));
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card stack">
      <h3>{t('rehearsal.title')}</h3>
      <p className="hint">{t('rehearsal.desc')}</p>
      <form className="stack" onSubmit={create}>
        <I18nTextField label={t('common.name')} value={name} onChange={setName} />
        <div className="row wrap">
          <Field label={t('rehearsal.ttl')}>
            <input type="number" min={1} max={REHEARSAL_MAX_TTL_HOURS} value={ttl} onChange={(e) => setTtl(Number(e.target.value))} />
          </Field>
          <div className="checks self-end">
            <label className="check">
              <input type="checkbox" checked={copyLinks} onChange={(e) => setCopyLinks(e.target.checked)} />
              {t('rehearsal.copyLinks')}
            </label>
            <label className="check">
              <input type="checkbox" checked={includeOverrides} onChange={(e) => setIncludeOverrides(e.target.checked)} />
              {t('rehearsal.includeOverrides')}
            </label>
          </div>
        </div>
        <div>
          <button className="btn-primary" disabled={busy || !name.primary.trim()}>
            {t('rehearsal.create')}
          </button>
        </div>
      </form>
      {res && (
        <div className="notice success stack">
          <div className="row between">
            <strong>{t('rehearsal.created', { at: fmtDateTime(res.expiresAt, lang) })}</strong>
            <button type="button" className="btn-sm btn-ghost" onClick={() => setRes(null)}>
              {t('common.close')}
            </button>
          </div>
          {res.organizer ? (
            <>
              <p className="notice warn">{t('rehearsal.once')}</p>
              <UrlBox label={t('rehearsal.organizerLink')} url={linkUrl(location.origin, res.eventId, 'organizer', res.organizer.token)} />
            </>
          ) : (
            <div>
              <a className="btn" href={rolePagePath(res.eventId, 'organizer')} target="_blank" rel="noreferrer">
                {t('rehearsal.open')} ↗
              </a>
            </div>
          )}
          {res.links.length > 0 && (
            <>
              <h3>{t('rehearsal.links')}</h3>
              {!res.organizer && <p className="notice warn">{t('rehearsal.once')}</p>}
              {res.links.map(({ link, token }) => (
                <div key={link.id} className="stack link-block">
                  <strong>
                    {link.label} <span className="muted small">({t(`role.${link.role}`)})</span>
                  </strong>
                  <LinkUrls eventId={res.eventId} link={link} token={token} />
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** `<event-name>-<YYYY-MM-DD>.json`, safe for common file systems. */
export function exportFileName(name: string, d = new Date()): string {
  const safe =
    name
      .trim()
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '')
      .replace(/\s+/g, '-')
      .slice(0, 80) || 'event';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${safe}-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`;
}

/** GET /export saved client-side as a JSON file. Resolves true when the download started. */
function useExportDownload(): { download: () => Promise<boolean>; busy: boolean } {
  const { t } = useI18n();
  const s = useStream();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      const file = await s.api.exportFile();
      const blob = new Blob([JSON.stringify(file)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = exportFileName(s.state.config.name.primary);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      toast.push('success', t('export.done'));
      return true;
    } catch (e) {
      toast.error(e);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { download, busy };
}

/** Organizer: GET /export saved client-side as a JSON file. */
export function ExportPanel() {
  const { t } = useI18n();
  const { download, busy } = useExportDownload();
  return (
    <section className="card stack">
      <h3>{t('export.title')}</h3>
      <p className="hint">{t('export.desc')}</p>
      <div>
        <button type="button" onClick={() => void download()} disabled={busy}>
          {t('export.download')}
        </button>
      </div>
    </section>
  );
}

/** The names an organizer may type to confirm a delete (the server accepts the same ones). */
export function deleteNames(name: I18nText): string[] {
  return [name.primary, name.en, name.ja].filter((x): x is string => !!x?.trim()).map((x) => x.trim());
}

/**
 * Organizer: delete the event (DELETE /api/e/:id). Locked behind "Delete event…": the organizer
 * types the event name, and may download an export first. The server then closes every socket,
 * so this page switches to the "deleted" notice by itself.
 */
export function DeletePanel() {
  const { t, lang } = useI18n();
  const s = useStream();
  const toast = useToast();
  const exp = useExportDownload();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [exported, setExported] = useState(false);
  const [busy, setBusy] = useState(false);
  const shown = text(s.state.config.name, lang);
  const matches = deleteNames(s.state.config.name).includes(typed.trim());

  const close = () => {
    setOpen(false);
    setTyped('');
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!matches) return;
    setBusy(true);
    try {
      await s.api.deleteEvent(typed.trim());
      // The socket closes with "deleted" and the page shows the notice.
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card stack danger-zone">
      <h3>{t('delete.title')}</h3>
      <p className="hint">{t('delete.desc', { days: DELETE_GRACE_DAYS })}</p>
      {!open ? (
        <div>
          <button type="button" className="btn-danger" onClick={() => setOpen(true)}>
            {t('delete.open')}
          </button>
        </div>
      ) : (
        <form className="stack" onSubmit={submit}>
          <div className="notice error">{t('delete.warn', { name: shown, days: DELETE_GRACE_DAYS })}</div>
          <div className="row wrap">
            <button
              type="button"
              onClick={async () => {
                if (await exp.download()) setExported(true);
              }}
              disabled={exp.busy}
            >
              {t('delete.exportFirst')}
            </button>
            {exported && <span className="tag">{t('delete.exported')}</span>}
          </div>
          <Field label={t('delete.typeName', { name: shown })}>
            <input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={typed.trim() !== '' && !matches}
            />
          </Field>
          <div className="row">
            <button className="btn-danger" disabled={!matches || busy}>
              {t('delete.confirm')}
            </button>
            <button type="button" className="btn-ghost" onClick={close}>
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
