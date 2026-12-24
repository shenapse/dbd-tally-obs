import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { DEFAULT_CASTER_DELAY_MS, ROLES, type CreateLinkResponse, type LinkInfo, type Role } from '@dto/core';
import { useI18n } from '../../i18n';
import { fmtDateTime } from '../../lib/format';
import { useStream } from '../../lib/streamContext';
import { useToast } from '../../lib/toast';
import { Empty, Field } from '../../components/common';
import { LinkUrls } from '../../components/LinkUrls';
import { EventStaff } from './EventStaff';

/** Organizers log in, so new organizer links are not offered. */
const LINK_ROLES = ROLES.filter((r) => r !== 'organizer');
const hasDelay = (r: Role) => r === 'caster' || r === 'api';

export function LinksManager() {
  const { t, lang } = useI18n();
  const s = useStream();
  const toast = useToast();
  const [links, setLinks] = useState<LinkInfo[] | null>(null);
  const [role, setRole] = useState<Role>('inputter');
  const [label, setLabel] = useState('');
  const [delaySec, setDelaySec] = useState(DEFAULT_CASTER_DELAY_MS / 1000);
  const [fresh, setFresh] = useState<CreateLinkResponse | null>(null);

  const load = useCallback(async () => {
    try {
      setLinks((await s.api.links()).links);
    } catch (e) {
      toast.error(e);
    }
  }, [s.api, toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const res = await s.api.createLink({ role, label: label.trim() || t(`role.${role}`), ...(hasDelay(role) ? { delayMs: Math.round(delaySec * 1000) } : {}) });
      setFresh(res);
      setLabel('');
      void load();
    } catch (err) {
      toast.error(err);
    }
  };

  const revoke = async (l: LinkInfo) => {
    if (!confirm(t('links.confirmRevoke', { name: l.label }))) return;
    try {
      await s.api.revokeLink(l.id);
      if (fresh?.link.id === l.id) setFresh(null);
      void load();
    } catch (e) {
      toast.error(e);
    }
  };

  const reissue = async (l: LinkInfo) => {
    if (!confirm(t('links.confirmReissue', { name: l.label }))) return;
    try {
      setFresh(await s.api.reissueLink(l.id));
      void load();
    } catch (e) {
      toast.error(e);
    }
  };

  return (
    <div className="stack">
      {s.token === null && <EventStaff />}
      <section className="card">
        <h2>{t('links.create')}</h2>
        <p className="hint">{t('links.createHint')}</p>
        <form className="row wrap" onSubmit={create}>
          <Field label={t('links.role')}>
            <select value={role} onChange={(e) => setRole(e.target.value as Role)}>
              {LINK_ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(`role.${r}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('links.label')} className="grow">
            <input value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} placeholder={t(`role.${role}`)} />
          </Field>
          {hasDelay(role) && (
            <Field label={role === 'api' ? t('links.delayApi') : t('links.delay')}>
              <input type="number" min={0} max={1800} value={delaySec} onChange={(e) => setDelaySec(Number(e.target.value))} />
            </Field>
          )}
          <button className="btn-primary self-end">{t('common.create')}</button>
        </form>
        {role === 'api' && (
          <p className="hint">
            {t('links.apiNoPage')}{' '}
            <a href={`/docs/api?event=${s.eventId}`} target="_blank" rel="noreferrer">
              {t('links.apiDocs')} ↗
            </a>
          </p>
        )}
        {fresh && <FreshLink res={fresh} eventId={s.eventId} onClose={() => setFresh(null)} />}
      </section>

      <section className="card">
        <div className="row between wrap">
          <h2>{t('links.title')}</h2>
          <a href={`/docs/api?event=${s.eventId}`} target="_blank" rel="noreferrer" className="small">
            {t('links.apiDocs')} ↗
          </a>
        </div>
        {links?.some((l) => l.revoked) && <p className="hint">{t('links.revokedHint')}</p>}
        {!links ? null : links.length === 0 ? (
          <Empty>{t('links.empty')}</Empty>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>{t('links.label')}</th>
                <th>{t('links.role')}</th>
                <th>{t('links.delay')}</th>
                <th>{t('admin.createdAt')}</th>
                <th>{t('common.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {links.map((l) => (
                <tr key={l.id} className={l.revoked ? 'revoked' : ''}>
                  <td>
                    {l.label} {l.id === s.me?.linkId && <span className="tag">{t('common.you')}</span>}{' '}
                    {l.imported && l.revoked && <span className="tag tag-warn">{t('links.imported')}</span>}
                  </td>
                  <td>{t(`role.${l.role}`)}</td>
                  <td>{hasDelay(l.role) ? `${l.delayMs / 1000}s` : ''}</td>
                  <td>{fmtDateTime(l.createdAt, lang)}</td>
                  <td>
                    <div className="row">
                      {l.revoked ? (
                        <>
                          <span className="tag tag-danger">{t('links.revoked')}</span>
                          {(l.role !== 'organizer' || s.token !== null) && (
                            <button className="btn-sm" onClick={() => reissue(l)} title={t('links.revokedHint')}>
                              {t('links.reissueRevoked')}
                            </button>
                          )}
                        </>
                      ) : (
                        <>
                          <button className="btn-sm" onClick={() => reissue(l)} disabled={l.id === s.me?.linkId}>
                            {t('links.reissue')}
                          </button>
                          <button className="btn-sm btn-danger" onClick={() => revoke(l)} disabled={l.id === s.me?.linkId}>
                            {t('links.revoke')}
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function FreshLink({ res, eventId, onClose }: { res: CreateLinkResponse; eventId: string; onClose: () => void }) {
  const { t } = useI18n();
  const { link, token } = res;
  return (
    <div className="notice success stack">
      <div className="row between">
        <strong>{t('links.newUrl', { name: link.label })}</strong>
        <button type="button" className="btn-sm btn-ghost" onClick={onClose}>
          {t('common.close')}
        </button>
      </div>
      <LinkUrls eventId={eventId} link={link} token={token} />
    </div>
  );
}
