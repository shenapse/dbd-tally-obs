import type { ReactNode } from 'react';
import { useParams } from 'react-router';
import { EVENT_ID_RE, text, type Role } from '@dto/core';
import { useI18n } from '../i18n';
import { useHashSecret } from '../lib/hashAuth';
import { StreamProvider } from '../lib/streamContext';
import { useEventStream, type EventStream } from '../lib/useEventStream';
import { ConnBadge, ExpiredNotice, LangToggle, RehearsalBanner } from './common';

/** Resolves :eventId and the #t= secret, opens the event stream and renders the staff chrome. */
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
  if (!secret || !EVENT_ID_RE.test(eventId)) {
    return (
      <div className="page narrow">
        <header className="topbar">
          <div className="brand">{t('app.name')}</div>
          <LangToggle />
        </header>
        <p className="notice error">{t('auth.noToken')}</p>
      </div>
    );
  }
  return (
    <Connected eventId={eventId} secret={secret} title={title} allowed={allowed}>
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
  secret: string;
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
            {stream.me?.label && role && stream.me.label !== t(`role.${role}`) && <span className="muted">{stream.me.label}</span>}
            <ConnBadge status={stream.status} />
            <LangToggle />
          </div>
        </header>
        {stream.status === 'expired' || stream.status === 'deleted' ? (
          <ExpiredNotice kind={stream.status} />
        ) : stream.status === 'unauthorized' ? (
          <p className="notice error">{t('conn.unauthorized')}</p>
        ) : !stream.me ? (
          <p className="muted padded">{t('common.loading')}</p>
        ) : wrongRole ? (
          <p className="notice error">{t('auth.wrongRole', { role: t(`role.${role}`) })}</p>
        ) : (
          children(stream)
        )}
      </div>
    </StreamProvider>
  );
}
