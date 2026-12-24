import type { ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { EVENT_ID_RE, rolePagePath, text, type Role } from '@dto/core';
import { useI18n } from '../i18n';
import { useHashSecret } from '../lib/hashAuth';
import { StreamProvider } from '../lib/streamContext';
import { useEventStream, type EventStream } from '../lib/useEventStream';
import { AccountMenu, LoginCard } from './Account';
import { ClaimEventBanner } from './ClaimEventBanner';
import { ConnBadge, ExpiredNotice, LangToggle, RehearsalBanner } from './common';

/**
 * Resolves :eventId and opens the event stream, with the link token in #t= if there is one, else
 * with the login session. Renders the staff chrome.
 */
export function EventPage({
  title,
  allowed,
  children,
}: {
  title: string;
  allowed: Role[];
  children: (s: EventStream) => ReactNode;
}) {
  const { eventId = '' } = useParams();
  const secret = useHashSecret();
  const { t } = useI18n();
  if (!EVENT_ID_RE.test(eventId)) {
    return (
      <div className="page narrow">
        <header className="topbar">
          <div className="brand">{t('app.name')}</div>
          <LangToggle />
        </header>
        <p className="notice error">{t('err.unknown_event')}</p>
      </div>
    );
  }
  return (
    <Connected key={secret ?? ''} eventId={eventId} secret={secret} title={title} allowed={allowed}>
      {children}
    </Connected>
  );
}

function Connected({
  eventId,
  secret,
  title,
  allowed,
  children,
}: {
  eventId: string;
  secret: string | null;
  title: string;
  allowed: Role[];
  children: (s: EventStream) => ReactNode;
}) {
  const stream = useEventStream(eventId, secret);
  const { t, lang } = useI18n();
  const role = stream.me?.role;
  const wrongRole = role && !allowed.includes(role);
  return (
    <StreamProvider stream={stream}>
      <div className="page">
        {stream.state.config.sandbox && stream.status !== 'expired' && stream.status !== 'deleted' && (
          <RehearsalBanner expiresAt={stream.me?.expiresAt} />
        )}
        <header className="topbar">
          <div className="brand">
            <span className="brand-app">{t('app.name')}</span>
            <span className="brand-event">{text(stream.state.config.name, lang)}</span>
          </div>
          <div className="topbar-right">
            {title && role && title !== t(`role.${role}`) && <span className="page-title">{title}</span>}
            {role && <span className="role-badge">{t(`role.${role}`)}</span>}
            {secret === null && <AccountMenu />}
            {secret !== null && stream.me?.label && role && stream.me.label !== t(`role.${role}`) && <span className="muted">{stream.me.label}</span>}
            <ConnBadge status={stream.status} />
            <LangToggle />
          </div>
        </header>
        {stream.status === 'expired' || stream.status === 'deleted' ? (
          <ExpiredNotice kind={stream.status} />
        ) : stream.status === 'unauthorized' && secret === null ? (
          <main>
            <LoginCard>
              <p>{t('auth.loginOrLink')}</p>
            </LoginCard>
          </main>
        ) : stream.status === 'unauthorized' ? (
          <div className="notice error">
            {t('conn.unauthorized')} <Link to={location.pathname}>{t('auth.useLogin')}</Link>
          </div>
        ) : stream.status === 'noAccess' ? (
          <p className="notice error">
            {t('auth.noAccess')} <Link to="/">{t('auth.home')}</Link>
          </p>
        ) : !stream.me ? (
          <p className="muted padded">{t('common.loading')}</p>
        ) : wrongRole ? (
          <p className="notice error">
            {secret === null ? (
              <>
                {t('auth.wrongRoleLogin', { role: t(`role.${role}`) })} <Link to={rolePagePath(eventId, role)}>{t('auth.yourPage')}</Link>
              </>
            ) : (
              t('auth.wrongRole', { role: t(`role.${role}`) })
            )}
          </p>
        ) : (
          <>
            {secret !== null && role === 'organizer' && <ClaimEventBanner />}
            {children(stream)}
          </>
        )}
      </div>
    </StreamProvider>
  );
}
