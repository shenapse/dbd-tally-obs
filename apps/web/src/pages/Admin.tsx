import { useState, type FormEvent } from 'react';
import { linkUrl, type I18nText, type Mode, type RegistryEntry } from '@dto/core';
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
        <LangToggle />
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
                  </tr>
                </thead>
                <tbody>
                  {events.map((ev) => (
                    <tr key={ev.id}>
                      <td>
                        {ev.name} {ev.sandbox && <span className="tag">sandbox</span>}
                      </td>
                      <td>{ev.mode}</td>
                      <td className="mono small">{ev.id}</td>
                      <td>{fmtDateTime(ev.createdAt, lang)}</td>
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
