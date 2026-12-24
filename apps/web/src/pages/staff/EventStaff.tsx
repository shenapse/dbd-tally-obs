import { useEffect, useState } from 'react';
import { GRANT_ROLES, type EventStaffMember, type EventStaffResponse, type GrantRole } from '@dto/core';
import { useI18n } from '../../i18n';
import { ApiError } from '../../lib/api';
import { useStream } from '../../lib/streamContext';
import { useToast } from '../../lib/toast';
import { UserName, memberRoleKey } from '../../components/Account';

/** Organizer: what each member of the organization may do in this event. */
export function EventStaff() {
  const { t } = useI18n();
  const s = useStream();
  const toast = useToast();
  const [staff, setStaff] = useState<EventStaffResponse | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stale = false;
    s.api
      .staff()
      .then((r) => !stale && setStaff(r))
      // An admin looking at an event that has no organization yet: nothing to show.
      .catch((e: unknown) => !stale && !(e instanceof ApiError && e.code === 'no_org') && toast.error(e));
    return () => {
      stale = true;
    };
  }, [s.api, toast]);

  if (!staff) return null;
  const change = async (m: EventStaffMember, v: string) => {
    setBusy(true);
    try {
      setStaff(await s.api.setStaffRole(m.id, v === '' ? null : (v as GrantRole)));
    } catch (e) {
      toast.error(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card">
      <div className="row between wrap">
        <h2>{t('staff.title')}</h2>
        <a href={`/orgs/${staff.org.id}`} className="small">
          {t('staff.manage', { org: staff.org.name })}
        </a>
      </div>
      <p className="hint">{t('staff.hint')}</p>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('common.name')}</th>
              <th>{t('org.defaultRole')}</th>
              <th>{t('staff.here')}</th>
            </tr>
          </thead>
          <tbody>
            {staff.members.map((m) => (
              <tr key={m.id}>
                <td>
                  <UserName user={m} />
                </td>
                <td>{t(memberRoleKey(m.orgRole))}</td>
                <td>
                  {m.orgRole === 'organizer' ? (
                    <span className="muted">{t('staff.full')}</span>
                  ) : (
                    <select
                      aria-label={t('org.roleOf', { name: m.name })}
                      value={m.override ?? ''}
                      disabled={busy}
                      onChange={(e) => void change(m, e.target.value)}
                    >
                      <option value="">{t('staff.default', { role: t(memberRoleKey(m.orgRole)) })}</option>
                      {GRANT_ROLES.map((r) => (
                        <option key={r} value={r}>
                          {t(memberRoleKey(r))}
                        </option>
                      ))}
                    </select>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
