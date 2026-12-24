import { Link } from 'react-router';
import { useT, type MessageKey } from '../i18n';
import { AccountPage, LoginButton, memberRoleKey } from '../components/Account';
import { loginError, useSession } from '../lib/session';

const LOGIN_ERRORS = ['denied', 'state', 'rate_limited', 'not_configured'];

export function Landing() {
  const t = useT();
  const { me } = useSession();
  const failed = loginError();
  return (
    <AccountPage>
      {failed && !me?.user && (
        <p className="notice error" role="alert">
          {t(`account.error.${LOGIN_ERRORS.includes(failed) ? failed : 'failed'}` as MessageKey)}
        </p>
      )}
      {me?.user ? (
        <section className="card stack">
          <h2>{t('home.orgs')}</h2>
          {me.orgs.length === 0 ? (
            <p className="muted">{t('home.noOrgs')}</p>
          ) : (
            <ul className="plain-list">
              {me.orgs.map((o) => (
                <li key={o.id}>
                  <Link to={`/orgs/${o.id}`}>{o.name}</Link> <span className="tag">{t(memberRoleKey(o.role))}</span>
                </li>
              ))}
            </ul>
          )}
          {me.user.admin && (
            <div>
              <Link className="btn" to="/admin">
                {t('landing.admin')}
              </Link>
            </div>
          )}
        </section>
      ) : (
        <div className="landing">
          <h1>{t('app.name')}</h1>
          <p className="lead">{t('app.tagline')}</p>
          <p>{t('landing.body')}</p>
          <p className="muted">{t('landing.howto')}</p>
          {me && !me.loginEnabled ? !failed && <p className="notice warn">{t('account.error.not_configured')}</p> : <LoginButton />}
          <p className="muted small">{t('account.privacy')}</p>
        </div>
      )}
      <Link to="/docs/api" className="small">
        {t('landing.apiDocs')}
      </Link>
    </AccountPage>
  );
}
