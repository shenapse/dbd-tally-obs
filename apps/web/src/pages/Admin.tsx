import { useState, type ChangeEvent, type FormEvent } from 'react';
import { Link } from 'react-router';
import {
  EXPORT_FORMAT,
  linkUrl,
  REHEARSAL_DEFAULT_TTL_HOURS,
  REHEARSAL_MAX_TTL_HOURS,
  type ExportFile,
  type I18nText,
  type Mode,
  type RegistryEntry,
} from '@dto/core';
import { useI18n } from '../i18n';
import { adminApi } from '../lib/api';
import { cleanI18n, emptyI18n, fmtDateTime } from '../lib/format';
import { useToast } from '../lib/toast';
import { Empty, Field, I18nTextField, LangToggle, UrlBox } from '../components/common';

const KEY_STORAGE = 'dto.adminKey';

export function Admin() {
  const { t, lang } = useI18n();
  const toast = useToast();
  const [key, setKey] = useState(() => sessionStorage.getItem(KEY_STORAGE) ?? '');
  const [events, setEvents] = useState<RegistryEntry[] | null>(null);
  const [name, setName] = useState<I18nText>(emptyI18n);
  const [mode, setMode] = useState<Mode>('1v4');
  const [created, setCreated] = useState<{ id: string; url: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const saveKey = (k: string) => {
    setKey(k);
    if (k) sessionStorage.setItem(KEY_STORAGE, k);
    else sessionStorage.removeItem(KEY_STORAGE);
  };

  const load = async () => {
    try {
      const res = await adminApi.listEvents(key);
      setEvents(res.events.sort((a, b) => b.createdAt - a.createdAt));
    } catch (e) {
      toast.error(e);
    }
  };

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await adminApi.createEvent(key, { name: cleanI18n(name), mode });
      setCreated({ id: res.eventId, url: linkUrl(location.origin, res.eventId, 'organizer', res.organizer.token) });
      setName(emptyI18n());
      void load();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page narrow">
      <header className="topbar">
        <div className="brand">
          <span className="brand-app">{t('app.name')}</span>
          <span className="brand-event">{t('admin.title')}</span>
        </div>
        <div className="topbar-right">
          <Link to="/docs/api" className="small">
            {t('admin.apiDocs')}
          </Link>
          <LangToggle />
        </div>
      </header>
      <main className="stack">
        <section className="card">
          <Field label={t('admin.key')}>
            <div className="row">
              <input type="password" className="grow" value={key} onChange={(e) => saveKey(e.target.value)} autoComplete="off" />
              <button type="button" onClick={load} disabled={!key}>
                {t('admin.load')}
              </button>
              <button type="button" className="btn-ghost" onClick={() => saveKey('')}>
                {t('admin.forget')}
              </button>
            </div>
          </Field>
          <div className="hint">{t('admin.keyHint')}</div>
        </section>

        <section className="card">
          <h2>{t('admin.create')}</h2>
          <form onSubmit={create} className="stack">
            <I18nTextField label={t('common.name')} value={name} onChange={setName} />
            <Field label={t('admin.mode')}>
              <select value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
                <option value="1v4">1v4</option>
                <option value="1v1">1v1</option>
              </select>
            </Field>
            <div>
              <button className="btn-primary" disabled={!key || !name.primary.trim() || busy}>
                {t('common.create')}
              </button>
            </div>
          </form>
          {created && (
            <div className="notice success">
              <p>{t('admin.created')}</p>
              <UrlBox label={t('admin.organizerLink')} url={created.url} />
            </div>
          )}
        </section>

        <ImportEvent adminKey={key} onImported={load} />

        {events && (
          <section className="card">
            <h2>{t('admin.events')}</h2>
            {events.length === 0 ? (
              <Empty>{t('admin.noEvents')}</Empty>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('common.name')}</th>
                    <th>{t('admin.mode')}</th>
                    <th>{t('common.id')}</th>
                    <th>{t('admin.createdAt')}</th>
                    <th>{t('admin.source')}</th>
                    <th>{t('admin.expires')}</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((ev) => (
                    <tr key={ev.id}>
                      <td>
                        {ev.name} {ev.sandbox && <span className="tag tag-warn">{t('admin.rehearsal')}</span>}
                      </td>
                      <td>{ev.mode}</td>
                      <td className="mono small">{ev.id}</td>
                      <td>{fmtDateTime(ev.createdAt, lang)}</td>
                      <td className="small">
                        {ev.sandboxOf ? (
                          <span title={ev.sandboxOf}>
                            {events.find((x) => x.id === ev.sandboxOf)?.name ?? <span className="mono">{ev.sandboxOf.slice(0, 8)}…</span>}
                          </span>
                        ) : (
                          ''
                        )}
                      </td>
                      <td className="small">
                        {ev.expiresAt ? (
                          <>
                            {fmtDateTime(ev.expiresAt, lang)}{' '}
                            {ev.expiresAt < Date.now() && <span className="tag tag-danger">{t('admin.expired')}</span>}
                          </>
                        ) : (
                          ''
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        )}
      </main>
    </div>
  );
}

/** POST /api/admin/import from an export file picked on disk. */
function ImportEvent({ adminKey, onImported }: { adminKey: string; onImported: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [file, setFile] = useState<ExportFile | null>(null);
  const [sandbox, setSandbox] = useState(false);
  const [ttl, setTtl] = useState(REHEARSAL_DEFAULT_TTL_HOURS);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<string | null>(null);

  const pick = async (e: ChangeEvent<HTMLInputElement>) => {
    setFile(null);
    setCreated(null);
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text()) as Partial<ExportFile>;
      if (data?.format !== EXPORT_FORMAT || !Array.isArray(data.entries) || !data.event) throw new Error('format');
      setFile(data as ExportFile);
      setSandbox(!!data.event.sandbox);
    } catch {
      toast.push('error', t('admin.importBadFile'));
      e.target.value = '';
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    try {
      const ttlHours = Math.min(REHEARSAL_MAX_TTL_HOURS, Math.max(1, Math.round(ttl)));
      const res = await adminApi.importEvent(adminKey, { file, ...(sandbox ? { sandbox: true, ttlHours } : {}) });
      setCreated(linkUrl(location.origin, res.eventId, 'organizer', res.organizer.token));
      onImported();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card">
      <h2>{t('admin.import')}</h2>
      <p className="hint">{t('admin.importDesc')}</p>
      <form onSubmit={submit} className="stack">
        <Field label={t('admin.importFile')}>
          <input type="file" accept="application/json,.json" onChange={pick} />
        </Field>
        {file && (
          <p className="muted small">
            {t('admin.importSummary', { name: file.event.name.primary, entries: file.entries.length, links: file.links.length })}
          </p>
        )}
        <div className="row wrap">
          <label className="check self-end">
            <input type="checkbox" checked={sandbox} onChange={(e) => setSandbox(e.target.checked)} />
            {t('admin.importSandbox')}
          </label>
          {sandbox && (
            <Field label={t('admin.importTtl')}>
              <input type="number" min={1} max={REHEARSAL_MAX_TTL_HOURS} value={ttl} onChange={(e) => setTtl(Number(e.target.value))} />
            </Field>
          )}
        </div>
        <div>
          <button className="btn-primary" disabled={!adminKey || !file || busy}>
            {t('admin.import')}
          </button>
        </div>
      </form>
      {created && (
        <div className="notice success stack">
          <p>{t('admin.imported')}</p>
          <UrlBox label={t('admin.organizerLink')} url={created} />
          <p className="hint">{t('admin.importedLinks')}</p>
        </div>
      )}
    </section>
  );
}
