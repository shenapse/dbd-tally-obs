import { Link } from 'react-router';
import { useT } from '../i18n';
import { LangToggle } from '../components/common';

export function Landing() {
  const t = useT();
  return (
    <div className="page narrow">
      <header className="topbar">
        <div className="brand">
          <span className="brand-app">{t('app.name')}</span>
        </div>
        <LangToggle />
      </header>
      <main className="landing">
        <h1>{t('app.name')}</h1>
        <p className="lead">{t('app.tagline')}</p>
        <p>{t('landing.body')}</p>
        <p className="muted">{t('landing.howto')}</p>
        <Link className="btn btn-primary" to="/admin">
          {t('landing.admin')}
        </Link>
      </main>
    </div>
  );
}
