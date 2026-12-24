import { linkUrl, overlayUrl, type LinkInfo } from '@dto/core';
import { useT } from '../i18n';
import { downloadCustomTemplate } from '../overlay/customTemplate';
import { CopyButton, UrlBox } from './common';

export const apiBaseUrl = (origin: string, eventId: string) => `${origin}/api/e/${eventId}`;

/** curl examples for the read-only API. `token` may be a placeholder such as "$TOKEN". */
export function curlExamples(origin: string, eventId: string, token: string) {
  const base = apiBaseUrl(origin, eventId);
  const auth = `-H "Authorization: Bearer ${token}"`;
  return {
    snapshot: `curl ${auth} "${base}/snapshot?lang=en"`,
    log: `curl ${auth} "${base}/log?after=0"`,
    overlay: `curl ${auth} "${base}/overlay?lang=en"`,
    delay: `curl ${auth} "${base}/snapshot?delay=120000"`,
  };
}

/** Multi-line, copyable code block. */
export function CodeBox({ value, label }: { value: string; label?: string }) {
  return (
    <div className="codebox">
      {label && <div className="urlbox-label">{label}</div>}
      <div className="codebox-row">
        <pre className="mono">{value}</pre>
        <CopyButton value={value} />
      </div>
    </div>
  );
}

/** Base URL + curl examples for an API key (API keys have no page). */
export function ApiKeyUrls({ eventId, token }: { eventId: string; token: string }) {
  const t = useT();
  const ex = curlExamples(location.origin, eventId, token);
  return (
    <div className="stack">
      <p className="hint">{t('links.apiNoPage')}</p>
      <UrlBox label={t('links.apiToken')} url={token} />
      <UrlBox label={t('links.apiBase')} url={apiBaseUrl(location.origin, eventId)} />
      <div className="urlbox-label">{t('links.apiExamples')}</div>
      <CodeBox label={t('docs.snapshotEx')} value={ex.snapshot} />
      <CodeBox label={t('docs.logEx')} value={ex.log} />
      <div className="urlbox-label">{t('custom.title')}</div>
      <p className="hint">
        {t('custom.apiHint')} {t('custom.secret')}
      </p>
      <div>
        <button type="button" onClick={() => downloadCustomTemplate(eventId, token)}>
          {t('custom.download')}
        </button>
      </div>
      <a href={`/docs/api?event=${eventId}`} target="_blank" rel="noreferrer" className="small">
        {t('links.apiDocs')} ↗
      </a>
    </div>
  );
}

/** The URLs a freshly issued link token gives access to (page, overlay, or API). */
export function LinkUrls({ eventId, link, token }: { eventId: string; link: Pick<LinkInfo, 'role' | 'label'>; token: string }) {
  const t = useT();
  if (link.role === 'api') return <ApiKeyUrls eventId={eventId} token={token} />;
  return (
    <>
      <UrlBox label={t(`role.${link.role}`)} url={linkUrl(location.origin, eventId, link.role, token)} />
      {link.role === 'caster' && <UrlBox label={t('links.overlayUrl')} url={overlayUrl(location.origin, eventId, token)} />}
    </>
  );
}
