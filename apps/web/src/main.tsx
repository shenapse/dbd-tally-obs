import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router';
import { I18nProvider } from './i18n';
import { SessionProvider, restoreAfterLogin } from './lib/session';
import { ToastProvider } from './lib/toast';
import { Admin } from './pages/Admin';
import { ApiDocs } from './pages/ApiDocs';
import { CasterPage } from './pages/CasterPage';
import { Invite } from './pages/Invite';
import { Landing } from './pages/Landing';
import { OrgPage } from './pages/OrgPage';
import { OverlayPage } from './pages/OverlayPage';
import { InputPage, OperatorPage, OrganizerPage } from './pages/StaffPages';
import './styles.css';

function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/admin" element={<Admin />} />
      <Route path="/orgs/:orgId" element={<OrgPage />} />
      <Route path="/invite" element={<Invite />} />
      <Route path="/docs/api" element={<ApiDocs />} />
      <Route path="/e/:eventId/organizer" element={<OrganizerPage />} />
      <Route path="/e/:eventId/operator" element={<OperatorPage />} />
      <Route path="/e/:eventId/input" element={<InputPage />} />
      <Route path="/e/:eventId/caster" element={<CasterPage />} />
      <Route path="/e/:eventId/overlay" element={<OverlayPage />} />
      <Route path="*" element={<Landing />} />
    </Routes>
  );
}

restoreAfterLogin();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
      <ToastProvider>
        <SessionProvider>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </SessionProvider>
      </ToastProvider>
    </I18nProvider>
  </StrictMode>,
);
