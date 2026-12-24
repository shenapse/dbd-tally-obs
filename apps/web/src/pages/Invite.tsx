import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import type { InvitePreview } from '@dto/core';
import { useT } from '../i18n';
import { AccountPage, RequireLogin, UserName, memberRoleKey } from '../components/Account';
import { accountApi, ApiError } from '../lib/api';
import { useHashSecret } from '../lib/hashAuth';
import { useSession } from '../lib/session';
import { useToast } from '../lib/toast';

/** /invite#t=<token>: join an organization. */
export function Invite() {
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const token = useHashSecret();
  const { me, reload } = useSession();
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPreview(null);
    setInvalid(!token);
    if (!token) return;
    let stale = false;
    accountApi
      .previewInvite(token)
      .then((p) => !stale && setPreview(p))
      .catch((e: unknown) => {
        if (stale) return;
        if (e instanceof ApiError && (e.status === 404 || e.status === 400)) setInvalid(true);
        else toast.error(e);
      });
    return () => {
      stale = true;
    };
  }, [token, toast]);

  const accept = async () => {
    setBusy(true);
    try {
      const r = await accountApi.acceptInvite(token!);
      toast.push('success', t(r.alreadyMember ? 'invite.already' : 'invite.joined', { org: r.org.name }));
      await reload();
      navigate(`/orgs/${r.org.id}`, { replace: true });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'invalid_invite') setInvalid(true);
      else toast.error(e);
      setBusy(false);
    }
  };

  const what = preview && <p>{t('invite.body', { org: preview.orgName, role: t(memberRoleKey(preview.role)) })}</p>;
  return (
    <AccountPage title={t('invite.title')}>
      {invalid ? (
        <p className="notice error">{t('invite.invalid')}</p>
      ) : !preview ? (
        <p className="muted">{t('common.loading')}</p>
      ) : (
        <RequireLogin intro={what}>
          <section className="card stack">
            <h2>{t('invite.title')}</h2>
            {what}
            {me?.user && (
              <p className="row">
                {t('invite.as')} <UserName user={me.user} />
              </p>
            )}
            <div>
              <button type="button" className="btn-primary" disabled={busy} onClick={() => void accept()}>
                {t('invite.accept')}
              </button>
            </div>
          </section>
        </RequireLogin>
      )}
    </AccountPage>
  );
}
