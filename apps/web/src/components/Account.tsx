import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { UserInfo } from '@dto/core';
import { useT, type MessageKey } from '../i18n';
import { startLogin, useSession } from '../lib/session';
import { LangToggle } from './common';

export function LoginButton() {
  const t = useT();
  return (
    <button type="button" className="btn-primary" onClick={startLogin}>
      {t('account.login')}
    </button>
  );
}

/** Shown in place of a page that needs a login. */
export function LoginCard({ children }: { children?: ReactNode }) {
  const t = useT();
  const { me } = useSession();
  return (
    <section className="card stack">
      <h2>{t('account.needed')}</h2>
      {children}
      <p className="muted small">{t('account.privacy')}</p>
      {me && !me.loginEnabled ? <p className="notice warn">{t('account.error.not_configured')}</p> : <div><LoginButton /></div>}
    </section>
  );
}

export function UserName({ user }: { user: Pick<UserInfo, 'name' | 'username' | 'avatarUrl'> }) {
  return (
    <span className="user">
      {user.avatarUrl ? <img className="avatar" src={user.avatarUrl} alt="" width={24} height={24} /> : <span className="avatar" aria-hidden="true" />}
      <span>{user.name}</span>
      <span className="muted small">@{user.username}</span>
    </span>
  );
}

/** Who is logged in, with logout (nothing when logged out). */
export function AccountMenu() {
  const t = useT();
  const { me, logout } = useSession();
  if (!me?.user) return null;
  return (
    <>
      <UserName user={me.user} />
      <button type="button" className="btn-sm btn-ghost" onClick={() => void logout()}>
        {t('account.logout')}
      </button>
    </>
  );
}

/** Header and body of the account pages (home, organization, invite, admin). */
export function AccountPage({ title, className = '', children }: { title?: string; className?: string; children: ReactNode }) {
  const t = useT();
  return (
    <div className={`page narrow ${className}`}>
      <header className="topbar">
        <div className="brand">
          <Link to="/" className="brand-app brand-link">
            {t('app.name')}
          </Link>
          {title && <span className="brand-event">{title}</span>}
        </div>
        <div className="topbar-right">
          <AccountMenu />
          <LangToggle />
        </div>
      </header>
      <main className="stack">{children}</main>
    </div>
  );
}

/** Renders `children` once logged in; otherwise the login card (or a loading/retry line). */
export function RequireLogin({ intro, children }: { intro?: ReactNode; children: ReactNode }) {
  const t = useT();
  const { me, failed, reload } = useSession();
  if (!me) {
    return failed ? (
      <button type="button" onClick={() => void reload()}>
        {t('admin.refresh')}
      </button>
    ) : (
      <p className="muted">{t('common.loading')}</p>
    );
  }
  return me.user ? <>{children}</> : <LoginCard>{intro}</LoginCard>;
}

export const memberRoleKey = (r: string) => `memberRole.${r}` as MessageKey;
