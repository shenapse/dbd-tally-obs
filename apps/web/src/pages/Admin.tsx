import { Fragment, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link } from 'react-router';
import {
  ADMIN_ACTIVITY_DEFAULT,
  ADMIN_ORGANIZER_LABEL,
  EXPORT_FORMAT,
  linkUrl,
  DELETE_GRACE_DAYS,
  REHEARSAL_DEFAULT_TTL_HOURS,
  REHEARSAL_MAX_TTL_HOURS,
  type AdminActivityResponse,
  type ExportFile,
  type I18nText,
  type Mode,
  type LogEntry,
  type RegistryEntry,
} from '@dto/core';
import { useI18n } from '../i18n';
import { adminApi } from '../lib/api';
import { describeEntry, type DescribeLog } from '../lib/describe';
import { BulkBar, filterEvents, STATUS_FILTERS, type StatusFilter } from './AdminBulk';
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
  /** Events whose recent changes are shown. */
  const [openActivity, setOpenActivity] = useState<Set<string>>(() => new Set());
  const [acting, setActing] = useState<string | null>(null);
  /** Organizer links created in this visit, by event id (shown once, like on create). */
  const [issued, setIssued] = useState<Map<string, string>>(() => new Map());
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  const visible = events ? filterEvents(events, query, statusFilter) : [];
  const selectedVisible = visible.filter((e) => selected.has(e.id));
  /** Narrowing the filter drops rows that are no longer shown from the selection. */
  const refilter = (q: string, st: StatusFilter) => {
    setQuery(q);
    setStatusFilter(st);
    if (!events) return;
    const shown = new Set(filterEvents(events, q, st).map((e) => e.id));
    setSelected((prev) => new Set([...prev].filter((id) => shown.has(id))));
  };
  const toggleSelected = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const allVisibleSelected = visible.length > 0 && selectedVisible.length === visible.length;
  const toggleAllVisible = () =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const e of visible) {
        if (allVisibleSelected) next.delete(e.id);
        else next.add(e.id);
      }
      return next;
    });

  const toggleActivity = (id: string) =>
    setOpenActivity((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /** Copies of `id` that are live now (they are deleted together with it). */
  const liveCopies = (id: string): RegistryEntry[] => {
    if (!events) return [];
    const out: RegistryEntry[] = [];
    const walk = (src: string) => {
      for (const e of events) {
        if (e.sandboxOf === src && !e.deletedAt) {
          out.push(e);
          walk(e.id);
        }
      }
    };
    walk(id);
    return out;
  };

  const act = async (ev: RegistryEntry, kind: 'delete' | 'restore' | 'purge') => {
    let question: string | null = null;
    if (kind === 'delete') {
      const copies = liveCopies(ev.id);
      question = t('admin.confirmDelete', { name: ev.name, days: DELETE_GRACE_DAYS });
      if (copies.length) question += `\n\n${t('admin.confirmDeleteCopies', { n: copies.length, names: copies.map((c) => c.name).join(', ') })}`;
    } else if (kind === 'purge') {
      question = t('admin.confirmPurge', { name: ev.name });
    }
    if (question && !confirm(question)) return;
    setActing(ev.id);
    try {
      if (kind === 'delete') {
        const r = await adminApi.deleteEvent(key, ev.id);
        toast.push('success', t('admin.deleted', { n: r.deleted.length }));
      } else if (kind === 'restore') {
        const r = await adminApi.restoreEvent(key, ev.id);
        toast.push('success', t('admin.restored', { n: r.restored.length }));
      } else {
        const r = await adminApi.purgeEvent(key, ev.id);
        toast.push('success', t('admin.purged', { n: r.purged.length }));
      }
    } catch (e) {
      toast.error(e);
    } finally {
      setActing(null);
      void load();
    }
  };

  const issueOrganizerLink = async (ev: RegistryEntry) => {
    if (!confirm(t('admin.confirmOrganizerLink', { name: ev.name, label: ADMIN_ORGANIZER_LABEL }))) return;
    setActing(ev.id);
    try {
      const r = await adminApi.organizerLink(key, ev.id);
      const url = linkUrl(location.origin, ev.id, 'organizer', r.token);
      setIssued((prev) => new Map(prev).set(ev.id, url));
    } catch (e) {
      toast.error(e);
      void load();
    } finally {
      setActing(null);
    }
  };
  const dismissIssued = (id: string) =>
    setIssued((prev) => {
      const next = new Map(prev);
      next.delete(id);
      return next;
    });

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
    <div className="page narrow admin">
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
            {events.length > 0 && (
              <div className="row wrap admin-filters">
                <input
                  type="search"
                  className="grow"
                  placeholder={t('admin.filterPlaceholder')}
                  aria-label={t('admin.filterPlaceholder')}
                  value={query}
                  onChange={(e) => refilter(e.target.value, statusFilter)}
                />
                <select aria-label={t('admin.status')} value={statusFilter} onChange={(e) => refilter(query, e.target.value as StatusFilter)}>
                  {STATUS_FILTERS.map((f) => (
                    <option key={f} value={f}>
                      {t(`admin.filter.${f}`)}
                    </option>
                  ))}
                </select>
                <span className="muted small">{t('admin.filterCount', { n: visible.length, total: events.length })}</span>
              </div>
            )}
            {selectedVisible.length > 0 && (
              <BulkBar
                adminKey={key}
                events={events}
                selected={selectedVisible}
                onClear={() => setSelected(new Set())}
                onDone={(gone) => {
                  setSelected((prev) => new Set([...prev].filter((id) => !gone.includes(id))));
                  void load();
                }}
              />
            )}
            {events.length === 0 ? (
              <Empty>{t('admin.noEvents')}</Empty>
            ) : visible.length === 0 ? (
              <Empty>{t('admin.noMatch')}</Empty>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th className="col-check">
                      <input
                        type="checkbox"
                        aria-label={t('admin.selectAll')}
                        checked={allVisibleSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = selectedVisible.length > 0 && !allVisibleSelected;
                        }}
                        onChange={toggleAllVisible}
                      />
                    </th>
                    <th>{t('common.name')}</th>
                    <th>{t('admin.mode')}</th>
                    <th>{t('common.id')}</th>
                    <th>{t('admin.createdAt')}</th>
                    <th>{t('admin.source')}</th>
                    <th>{t('admin.status')}</th>
                    <th>{t('admin.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((ev) => (
                    <Fragment key={ev.id}>
                      <tr className={[ev.deletedAt ? 'row-deleted' : '', selected.has(ev.id) ? 'row-selected' : ''].join(' ').trim() || undefined}>
                        <td className="col-check">
                          <input
                            type="checkbox"
                            aria-label={t('admin.selectRow', { name: ev.name })}
                            checked={selected.has(ev.id)}
                            onChange={() => toggleSelected(ev.id)}
                          />
                        </td>
                        <td>
                          {ev.name} {ev.sandbox && <span className="tag tag-warn">{t('admin.rehearsal')}</span>}
                        </td>
                        <td>{ev.mode}</td>
                        <td className="mono small" title={ev.id}>
                          {ev.id.slice(0, 8)}…
                        </td>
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
                          {ev.deletedAt ? (
                            <div className="stack-tight">
                              <span>
                                <span className="tag tag-danger">{t('admin.deletedTag')}</span>{' '}
                                {t(`admin.deletedBy.${ev.deletedBy ?? 'admin'}`, {
                                  source: events.find((x) => x.id === ev.deletedWith)?.name ?? ev.deletedWith?.slice(0, 8) ?? '',
                                })}{' '}
                                {fmtDateTime(ev.deletedAt, lang)}
                              </span>
                              {ev.purgeAt && <span className="muted">{t('admin.purgeAt', { at: fmtDateTime(ev.purgeAt, lang) })}</span>}
                            </div>
                          ) : ev.expiresAt ? (
                            <>
                              {t('admin.expires')} {fmtDateTime(ev.expiresAt, lang)}{' '}
                              {ev.expiresAt < Date.now() && <span className="tag tag-danger">{t('admin.expired')}</span>}
                            </>
                          ) : (
                            <span className="muted">{t('admin.live')}</span>
                          )}
                        </td>
                        <td>
                          <div className="row wrap">
                            <button
                              type="button"
                              className="btn-sm"
                              aria-expanded={openActivity.has(ev.id)}
                              onClick={() => toggleActivity(ev.id)}
                            >
                              {openActivity.has(ev.id) ? '▾' : '▸'} {t('admin.activity')}
                            </button>
                            {ev.deletedAt ? (
                              <>
                                <button type="button" className="btn-sm" disabled={acting === ev.id} onClick={() => act(ev, 'restore')}>
                                  {t('admin.restore')}
                                </button>
                                <button type="button" className="btn-sm btn-danger" disabled={acting === ev.id} onClick={() => act(ev, 'purge')}>
                                  {t('admin.purge')}
                                </button>
                              </>
                            ) : (
                              <>
                                <button type="button" className="btn-sm" disabled={acting === ev.id} onClick={() => issueOrganizerLink(ev)}>
                                  {t('admin.getOrganizerLink')}
                                </button>
                                <button type="button" className="btn-sm btn-danger" disabled={acting === ev.id} onClick={() => act(ev, 'delete')}>
                                  {t('common.delete')}
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                      {issued.has(ev.id) && !ev.deletedAt && (
                        <tr className="activity-row">
                          <td colSpan={8}>
                            <div className="notice success stack-tight">
                              <div className="row between">
                                <span>{t('admin.organizerLinkIssued', { name: ev.name })}</span>
                                <button type="button" className="btn-sm btn-ghost" onClick={() => dismissIssued(ev.id)}>
                                  {t('common.close')}
                                </button>
                              </div>
                              <UrlBox label={t('admin.organizerLink')} url={issued.get(ev.id)!} />
                            </div>
                          </td>
                        </tr>
                      )}
                      {openActivity.has(ev.id) && (
                        <tr className="activity-row">
                          <td colSpan={8}>
                            <Activity adminKey={key} eventId={ev.id} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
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

/** An admin's look at the latest changes of one event (GET /api/admin/events/:id/activity). */
function Activity({ adminKey, eventId }: { adminKey: string; eventId: string }) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const [data, setData] = useState<AdminActivityResponse | null>(null);
  const [failed, setFailed] = useState(false);

  const load = async () => {
    try {
      setData(await adminApi.activity(adminKey, eventId, ADMIN_ACTIVITY_DEFAULT));
      setFailed(false);
    } catch (e) {
      setFailed(true);
      toast.error(e);
    }
  };
  useEffect(() => {
    void load();
  }, [adminKey, eventId]);

  if (!data) return failed ? null : <p className="muted small">{t('common.loading')}</p>;
  const all = [...data.entries, ...data.related];
  const bySeqMap = new Map<number, LogEntry>(all.map((e) => [e.seq, e]));
  const log: DescribeLog = { entries: all.sort((a, b) => a.seq - b.seq), bySeq: (seq) => bySeqMap.get(seq) };
  const actors = new Map(data.actors.map((a) => [a.linkId, a]));
  const actorLabel = (id: string) => {
    const a = actors.get(id);
    return a ? `${a.label} (${t(`role.${a.role}`)})` : id.slice(0, 8);
  };

  return (
    <div className="stack-tight">
      <div className="row between">
        <span className="muted small">{t('admin.activityOf', { n: data.entries.length, total: data.total })}</span>
        <button type="button" className="btn-sm btn-ghost" onClick={() => void load()}>
          {t('admin.refresh')}
        </button>
      </div>
      {data.entries.length === 0 ? (
        <Empty>{t('admin.noActivity')}</Empty>
      ) : (
        <ol className="history history-admin">
          {data.entries.map((e) => (
            <li key={e.seq} className={e.type === 'revoke' ? 'meta' : ''}>
              <span className="mono muted">#{e.seq}</span>
              <span className="mono muted">{fmtDateTime(e.ts, lang)}</span>
              <span className="muted actor" title={actorLabel(e.actor)}>
                {actorLabel(e.actor)}
              </span>
              <span className="desc">{describeEntry(e, data.state, log, lang)}</span>
            </li>
          ))}
        </ol>
      )}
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
