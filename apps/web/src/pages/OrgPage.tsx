import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import {
  EXPORT_FORMAT,
  INVITE_MAX_USES,
  MEMBER_ROLES,
  REHEARSAL_DEFAULT_TTL_HOURS,
  REHEARSAL_MAX_TTL_HOURS,
  inviteUrl,
  rolePagePath,
  type ExportFile,
  type I18nText,
  type MemberRole,
  type Mode,
  type OrgDetail,
  type OrgMember,
} from '@dto/core';
import { useI18n } from '../i18n';
import { AccountPage, RequireLogin, UserName, memberRoleKey } from '../components/Account';
import { Empty, Field, I18nTextField, UrlBox } from '../components/common';
import { accountApi, ApiError } from '../lib/api';
import { cleanI18n, emptyI18n, fmtDateTime } from '../lib/format';
import { useSession } from '../lib/session';
import { useToast } from '../lib/toast';

export function OrgPage() {
  const { orgId = '' } = useParams();
  const [name, setName] = useState('');
  return (
    <AccountPage title={name} className="wide">
      <RequireLogin>
        <Org key={orgId} orgId={orgId} onName={setName} />
      </RequireLogin>
    </AccountPage>
  );
}

function Org({ orgId, onName }: { orgId: string; onName: (n: string) => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [detail, setDetail] = useState<OrgDetail | null>(null);
  const [missing, setMissing] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = await accountApi.org(orgId);
      setDetail(d);
      onName(d.org.name);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setMissing(true);
      else toast.error(e);
    }
  }, [orgId, onName, toast]);
  useEffect(() => {
    void load();
  }, [load]);

  if (missing) return <p className="notice error">{t('org.missing')}</p>;
  if (!detail) return <p className="muted">{t('common.loading')}</p>;
  const organizer = detail.org.role === 'organizer';
  return (
    <>
      <Events detail={detail} />
      {organizer && (
        <>
          <CreateEvent orgId={orgId} />
          <Members detail={detail} reload={load} />
          <Invites detail={detail} reload={load} />
          <ImportEvent orgId={orgId} />
          <Rename detail={detail} reload={load} />
        </>
      )}
      {!organizer && <Leave orgId={orgId} />}
    </>
  );
}

function Events({ detail }: { detail: OrgDetail }) {
  const { t, lang } = useI18n();
  return (
    <section className="card">
      <h2>{t('admin.events')}</h2>
      {detail.events.length === 0 ? (
        <Empty>{t(detail.org.role === 'organizer' ? 'admin.noEvents' : 'org.noEvents')}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t('common.name')}</th>
                <th>{t('admin.mode')}</th>
                <th>{t('admin.createdAt')}</th>
                <th>{t('org.yourRole')}</th>
                <th>{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {detail.events.map((e) => (
                <tr key={e.id}>
                  <td>
                    {e.name} {e.sandbox && <span className="tag tag-warn">{t('admin.rehearsal')}</span>}
                  </td>
                  <td>{e.mode}</td>
                  <td>{fmtDateTime(e.createdAt, lang)}</td>
                  <td>{t(`role.${e.role}`)}</td>
                  <td>
                    <Link className="btn btn-sm" to={rolePagePath(e.id, e.role)}>
                      {t('org.open')}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function CreateEvent({ orgId }: { orgId: string }) {
  const { t } = useI18n();
  const toast = useToast();
  const navigate = useNavigate();
  const [name, setName] = useState<I18nText>(emptyI18n);
  const [mode, setMode] = useState<Mode>('1v4');
  const [busy, setBusy] = useState(false);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await accountApi.createEvent(orgId, { name: cleanI18n(name), mode });
      navigate(rolePagePath(r.eventId, 'organizer'));
    } catch (err) {
      toast.error(err);
      setBusy(false);
    }
  };
  return (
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
          <button className="btn-primary" disabled={!name.primary.trim() || busy}>
            {t('common.create')}
          </button>
        </div>
      </form>
    </section>
  );
}

function RoleOptions() {
  const { t } = useI18n();
  return MEMBER_ROLES.map((r) => (
    <option key={r} value={r}>
      {t(memberRoleKey(r))}
    </option>
  ));
}

function Members({ detail, reload }: { detail: OrgDetail; reload: () => Promise<void> }) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const { me, reload: reloadSession } = useSession();
  const [busy, setBusy] = useState(false);
  const orgId = detail.org.id;
  const run = async (m: OrgMember, fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      if (m.id === me?.user?.id) await reloadSession();
    } catch (e) {
      toast.error(e);
    }
    await reload();
    setBusy(false);
  };
  const setRole = (m: OrgMember, role: MemberRole) => {
    const self = m.id === me?.user?.id;
    if (role === 'organizer' && !confirm(t('org.confirmPromote', { name: m.name }))) return;
    if (self && !confirm(t('org.confirmSelfDemote'))) return;
    void run(m, () => accountApi.setMember(orgId, m.id, role));
  };
  const remove = (m: OrgMember) => {
    if (!confirm(t('org.confirmRemove', { name: m.name }))) return;
    void run(m, () => accountApi.removeMember(orgId, m.id));
  };
  const members = detail.members ?? [];
  const organizers = members.filter((m) => m.role === 'organizer').length;
  return (
    <section className="card">
      <h2>{t('org.members')}</h2>
      <p className="hint">{t('org.membersHint')}</p>
      {members.length === 0 ? (
        <Empty>{t('org.noMembers')}</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t('common.name')}</th>
                <th>{t('org.defaultRole')}</th>
                <th>{t('org.joined')}</th>
                <th>{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => {
                const last = m.role === 'organizer' && organizers === 1;
                return (
                  <tr key={m.id}>
                    <td>
                      <UserName user={m} /> {m.id === me?.user?.id && <span className="tag">{t('common.you')}</span>}
                    </td>
                    <td>
                      <select
                        aria-label={t('org.roleOf', { name: m.name })}
                        value={m.role}
                        disabled={busy || last}
                        title={last ? t('err.last_organizer') : undefined}
                        onChange={(e) => setRole(m, e.target.value as MemberRole)}
                      >
                        <RoleOptions />
                      </select>
                    </td>
                    <td>{fmtDateTime(m.joinedAt, lang)}</td>
                    <td>
                      <button
                        type="button"
                        className="btn-sm btn-danger"
                        disabled={busy || last}
                        title={last ? t('err.last_organizer') : undefined}
                        onClick={() => remove(m)}
                      >
                        {t('common.remove')}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Invites({ detail, reload }: { detail: OrgDetail; reload: () => Promise<void> }) {
  const { t, lang } = useI18n();
  const toast = useToast();
  const [role, setRole] = useState<MemberRole>('inputter');
  const [maxUses, setMaxUses] = useState(1);
  const [days, setDays] = useState(7);
  const [fresh, setFresh] = useState<{ id: string; url: string; role: MemberRole } | null>(null);
  const orgId = detail.org.id;
  const create = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const r = await accountApi.createInvite(orgId, { role, maxUses: role === 'organizer' ? 1 : maxUses, ttlHours: days * 24 });
      setFresh({ id: r.invite.id, url: inviteUrl(location.origin, r.token), role });
      await reload();
    } catch (err) {
      toast.error(err);
    }
  };
  const withdraw = async (id: string) => {
    try {
      await accountApi.deleteInvite(orgId, id);
      if (fresh?.id === id) setFresh(null);
      await reload();
    } catch (e) {
      toast.error(e);
    }
  };
  const invites = detail.invites ?? [];
  return (
    <section className="card stack">
      <h2>{t('org.invites')}</h2>
      <p className="hint">{t('org.invitesHint')}</p>
      <form className="row wrap" onSubmit={create}>
        <Field label={t('org.defaultRole')}>
          <select value={role} onChange={(e) => setRole(e.target.value as MemberRole)}>
            <RoleOptions />
          </select>
        </Field>
        <Field label={t('org.maxUses')}>
          <input
            type="number"
            min={1}
            max={INVITE_MAX_USES}
            required
            value={role === 'organizer' ? 1 : maxUses}
            disabled={role === 'organizer'}
            onChange={(e) => setMaxUses(Number(e.target.value))}
          />
        </Field>
        <Field label={t('org.inviteDays')}>
          <input type="number" min={1} max={30} required value={days} onChange={(e) => setDays(Number(e.target.value))} />
        </Field>
        <button className="btn-primary self-end">{t('org.createInvite')}</button>
      </form>
      {fresh && (
        <div className="notice success stack">
          <p>{t('org.inviteCreated')}</p>
          <UrlBox label={t('org.inviteUrl', { role: t(memberRoleKey(fresh.role)) })} url={fresh.url} />
        </div>
      )}
      {invites.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t('org.defaultRole')}</th>
                <th>{t('org.uses')}</th>
                <th>{t('admin.expires')}</th>
                <th>{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {invites.map((i) => (
                <tr key={i.id}>
                  <td>{t(memberRoleKey(i.role))}</td>
                  <td>
                    {i.uses} / {i.maxUses}
                  </td>
                  <td>{fmtDateTime(i.expiresAt, lang)}</td>
                  <td>
                    <button type="button" className="btn-sm btn-danger" onClick={() => void withdraw(i.id)}>
                      {t('org.withdraw')}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Rename({ detail, reload }: { detail: OrgDetail; reload: () => Promise<void> }) {
  const { t } = useI18n();
  const toast = useToast();
  const { reload: reloadSession } = useSession();
  const [name, setName] = useState(detail.org.name);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await accountApi.renameOrg(detail.org.id, name.trim());
      await Promise.all([reload(), reloadSession()]);
    } catch (err) {
      toast.error(err);
    }
  };
  return (
    <section className="card">
      <h2>{t('org.name')}</h2>
      <form className="row" onSubmit={save}>
        <input className="grow" aria-label={t('org.name')} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        <button disabled={!name.trim() || name.trim() === detail.org.name}>{t('common.save')}</button>
      </form>
    </section>
  );
}

function Leave({ orgId }: { orgId: string }) {
  const { t } = useI18n();
  const toast = useToast();
  const navigate = useNavigate();
  const { me, reload } = useSession();
  const leave = async () => {
    if (!me?.user || !confirm(t('org.confirmLeave'))) return;
    try {
      await accountApi.removeMember(orgId, me.user.id);
      await reload();
      navigate('/');
    } catch (e) {
      toast.error(e);
    }
  };
  return (
    <div>
      <button type="button" className="btn-sm" onClick={() => void leave()}>
        {t('org.leave')}
      </button>
    </div>
  );
}

/** POST /api/orgs/:orgId/import from an export file picked on disk. */
function ImportEvent({ orgId }: { orgId: string }) {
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
      const res = await accountApi.importEvent(orgId, { file, ...(sandbox ? { sandbox: true, ttlHours } : {}) });
      setCreated(res.eventId);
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
          <button className="btn-primary" disabled={!file || busy}>
            {t('admin.import')}
          </button>
        </div>
      </form>
      {created && (
        <div className="notice success stack">
          <p>{t('admin.imported')}</p>
          <p className="hint">{t('admin.importedLinks')}</p>
          <div>
            <Link className="btn" to={rolePagePath(created, 'organizer')}>
              {t('org.open')}
            </Link>
          </div>
        </div>
      )}
    </section>
  );
}
