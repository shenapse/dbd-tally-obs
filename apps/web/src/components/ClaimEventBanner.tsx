import { useState } from 'react';
import { rolePagePath } from '@dto/core';
import { useT } from '../i18n';
import { useSession } from '../lib/session';
import { useStream } from '../lib/streamContext';
import { useToast } from '../lib/toast';
import { LoginButton } from './Account';

/**
 * On an event still run through an organizer link: move it into one of the user's organizations.
 * (Events in an organization have no working organizer links, so this never shows there.)
 */
export function ClaimEventBanner() {
  const t = useT();
  const s = useStream();
  const toast = useToast();
  const { me } = useSession();
  const [picked, setPicked] = useState('');
  const [busy, setBusy] = useState(false);
  if (!me?.loginEnabled) return null;
  const orgs = me.orgs.filter((o) => o.role === 'organizer');
  const orgId = picked || orgs[0]?.id || '';
  const claim = async () => {
    const org = orgs.find((o) => o.id === orgId);
    if (!org || !confirm(t('claimEvent.confirm', { org: org.name }))) return;
    setBusy(true);
    try {
      await s.api.claimOrg(orgId);
      // Full load without the fragment: from here on this page works through the login.
      location.replace(rolePagePath(s.eventId, 'organizer'));
    } catch (e) {
      toast.error(e);
      setBusy(false);
    }
  };
  return (
    <div className="content">
      <div className="notice warn stack">
        <strong>{t('claimEvent.title')}</strong>
        <span>{t('claimEvent.body')}</span>
        {!me.user ? (
          <div>
            <LoginButton />
          </div>
        ) : orgs.length === 0 ? (
          <span>{t('claimEvent.noOrg')}</span>
        ) : (
          <div className="row wrap">
            <select aria-label={t('org.org')} value={orgId} onChange={(e) => setPicked(e.target.value)}>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
            <button type="button" className="btn-primary" disabled={busy} onClick={() => void claim()}>
              {t('claimEvent.move')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
