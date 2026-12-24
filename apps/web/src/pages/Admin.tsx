import { Fragment, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import {
  ADMIN_ACTIVITY_DEFAULT,
  DELETE_GRACE_DAYS,
  inviteUrl,
  rolePagePath,
  type AdminActivityResponse,
  type AdminOrg,
  type LogEntry,
  type RegistryEntry,
} from '@dto/core';
import { useI18n } from '../i18n';
import { AccountPage, RequireLogin } from '../components/Account';
import { Empty, UrlBox } from '../components/common';
import { adminApi } from '../lib/api';
import { describeEntry, type DescribeLog } from '../lib/describe';
import { fmtDateTime } from '../lib/format';
import { useSession } from '../lib/session';
import { useToast } from '../lib/toast';
import { BulkBar, filterEvents, STATUS_FILTERS, type StatusFilter } from './AdminBulk';

export function Admin() {
  const { t } = useI18n();
  const { me } = useSession();
  return (
    <AccountPage title={t('admin.title')} className="admin">
      <RequireLogin>{me?.user?.admin ? <AdminBody /> : <p className="notice error">{t('admin.notAdmin')}</p>}</RequireLogin>
    </AccountPage>
  );
}

function AdminBody() {
  const { t, lang } = useI18n();
  const toast = useToast();
  const [orgs, setOrgs] = useState<AdminOrg[]>([]);
  const [events, setEvents] = useState<RegistryEntry[] | null>(null);
  /** Events whose recent changes are shown. */
  const [openActivity, setOpenActivity] = useState<Set<string>>(() => new Set());
  const [acting, setActing] = useState<string | null>(null);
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
        const r = await adminApi.deleteEvent(ev.id);
        toast.push('success', t('admin.deleted', { n: r.deleted.length }));
      } else if (kind === 'restore') {
        const r = await adminApi.restoreEvent(ev.id);
        toast.push('success', t('admin.restored', { n: r.restored.length }));
      } else {
        const r = await adminApi.purgeEvent(ev.id);
        toast.push('success', t('admin.purged', { n: r.purged.length }));
      }
    } catch (e) {
      toast.error(e);
    } finally {
      setActing(null);
      void load();
    }
  };

  const assignOrg = async (ev: RegistryEntry, orgId: string) => {
    const org = orgs.find((o) => o.id === orgId);
    if (!org || !confirm(t('admin.confirmAssign', { name: ev.name, org: org.name }))) return;
    setActing(ev.id);
    try {
      await adminApi.assignOrg(ev.id, orgId);
    } catch (e) {
      toast.error(e);
    } finally {
      setActing(null);
      void load();
    }
  };

  const load = async () => {
    try {
      const [ev, og] = await Promise.all([adminApi.listEvents(), adminApi.listOrgs()]);
      setEvents(ev.events.sort((a, b) => b.createdAt - a.createdAt));
      setOrgs(og.orgs);
    } catch (e) {
      toast.error(e);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  return (
    <>
      <Orgs orgs={orgs} onCreated={load} />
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
                    <th>{t('org.org')}</th>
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
                        <td>
                          {ev.orgId ? (
                            <Link to={`/orgs/${ev.orgId}`}>{ev.orgName ?? ev.orgId}</Link>
                          ) : (
                            <select
                              aria-label={t('admin.assignOrg', { name: ev.name })}
                              title={t('admin.assignHint')}
                              value=""
                              disabled={acting === ev.id || orgs.length === 0}
                              onChange={(e) => void assignOrg(ev, e.target.value)}
                            >
                              <option value="">{t('admin.noOrg')}</option>
                              {orgs.map((o) => (
                                <option key={o.id} value={o.id}>
                                  {o.name}
                                </option>
                              ))}
                            </select>
                          )}
                        </td>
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
                                <Link className="btn btn-sm" to={rolePagePath(ev.id, 'organizer')}>
                                  {t('org.open')}
                                </Link>
                                <button type="button" className="btn-sm btn-danger" disabled={acting === ev.id} onClick={() => act(ev, 'delete')}>
                                  {t('common.delete')}
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                      {openActivity.has(ev.id) && (
                        <tr className="activity-row">
                          <td colSpan={9}>
                            <Activity eventId={ev.id} />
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
    </>
  );
}

/** An admin's look at the latest changes of one event (GET /api/admin/events/:id/activity). */
function Activity({ eventId }: { eventId: string }) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const [data, setData] = useState<AdminActivityResponse | null>(null);
  const [failed, setFailed] = useState(false);

  const load = async () => {
    try {
      setData(await adminApi.activity(eventId, ADMIN_ACTIVITY_DEFAULT));
      setFailed(false);
    } catch (e) {
      setFailed(true);
      toast.error(e);
    }
  };
  useEffect(() => {
    void load();
  }, [eventId]);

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

/** Organizations: creating one gives a one-use invite for its first organizer. */
function Orgs({ orgs, onCreated }: { orgs: readonly AdminOrg[]; onCreated: () => Promise<void> }) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<{ name: string; url: string } | null>(null);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await adminApi.createOrg({ name: name.trim() });
      setFresh({ name: r.org.name, url: inviteUrl(location.origin, r.invite.token) });
      setName('');
      await onCreated();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack">
      <h2>{t('admin.orgs')}</h2>
      <form className="row" onSubmit={create}>
        <input className="grow" maxLength={80} placeholder={t('org.name')} aria-label={t('org.name')} value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn-primary" disabled={!name.trim() || busy}>
          {t('admin.createOrg')}
        </button>
      </form>
      {fresh && (
        <div className="notice success stack">
          <p>{t('admin.orgCreated', { org: fresh.name })}</p>
          <UrlBox label={t('org.inviteUrl', { role: t('role.organizer') })} url={fresh.url} />
        </div>
      )}
      {orgs.length === 0 ? (
        <Empty>{t('admin.noOrgs')}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t('org.name')}</th>
                <th>{t('role.organizer')}</th>
                <th>{t('org.members')}</th>
                <th>{t('admin.events')}</th>
                <th>{t('admin.createdAt')}</th>
              </tr>
            </thead>
            <tbody>
              {orgs.map((o) => (
                <tr key={o.id}>
                  <td>
                    <Link to={`/orgs/${o.id}`}>{o.name}</Link>
                  </td>
                  <td>{o.organizers === 0 ? <span className="tag tag-warn">{t('admin.noOrganizer')}</span> : o.organizers}</td>
                  <td>{o.members}</td>
                  <td>{o.events}</td>
                  <td>{fmtDateTime(o.createdAt, lang)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
