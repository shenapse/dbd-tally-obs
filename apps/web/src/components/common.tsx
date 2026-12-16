import { useState, type ReactNode } from 'react';
import { LANGS, type I18nText } from '@dto/core';
import { useI18n, useT } from '../i18n';
import type { ConnStatus } from '../lib/useEventStream';

export function LangToggle() {
  const { lang, setLang } = useI18n();
  return (
    <div className="seg" role="group" aria-label="Language">
      {LANGS.map((l) => (
        <button key={l} type="button" className={l === lang ? 'on' : ''} onClick={() => setLang(l)} aria-pressed={l === lang}>
          {l === 'en' ? 'EN' : '日本語'}
        </button>
      ))}
    </div>
  );
}

export function CopyButton({ value, className }: { value: string; className?: string }) {
  const t = useT();
  const [done, setDone] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = value;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setDone(true);
    setTimeout(() => setDone(false), 1500);
  };
  return (
    <button type="button" className={className ?? 'btn-sm'} onClick={copy}>
      {done ? t('common.copied') : t('common.copy')}
    </button>
  );
}

/** Read-only URL with a copy button. */
export function UrlBox({ label, url }: { label?: string; url: string }) {
  return (
    <div className="urlbox">
      {label && <div className="urlbox-label">{label}</div>}
      <div className="row">
        <input readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="mono grow" />
        <CopyButton value={url} />
      </div>
    </div>
  );
}

/** Primary + optional EN + JA inputs for any content name. */
export function I18nTextField({
  label,
  value,
  onChange,
  required = true,
  hint,
}: {
  label: string;
  value: I18nText;
  onChange: (v: I18nText) => void;
  required?: boolean;
  hint?: string;
}) {
  const t = useT();
  return (
    <fieldset className="i18n-field">
      <legend>{label}</legend>
      <div className="i18n-inputs">
        <label>
          <span>{t('i18n.primary')}</span>
          <input value={value.primary} required={required} maxLength={120} onChange={(e) => onChange({ ...value, primary: e.target.value })} />
        </label>
        <label>
          <span>{t('i18n.en')}</span>
          <input value={value.en ?? ''} maxLength={120} placeholder={t('common.optional')} onChange={(e) => onChange({ ...value, en: e.target.value })} />
        </label>
        <label>
          <span>{t('i18n.ja')}</span>
          <input value={value.ja ?? ''} maxLength={120} placeholder={t('common.optional')} onChange={(e) => onChange({ ...value, ja: e.target.value })} />
        </label>
      </div>
      {hint && <div className="hint">{hint}</div>}
    </fieldset>
  );
}

export function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={`field ${className ?? ''}`}>
      <span>{label}</span>
      {children}
    </label>
  );
}

export interface TabDef<K extends string> {
  id: K;
  label: string;
}

export function Tabs<K extends string>({ tabs, active, onChange }: { tabs: TabDef<K>[]; active: K; onChange: (k: K) => void }) {
  return (
    <nav className="tabs" role="tablist">
      {tabs.map((tab) => (
        <button key={tab.id} role="tab" type="button" aria-selected={tab.id === active} className={tab.id === active ? 'on' : ''} onClick={() => onChange(tab.id)}>
          {tab.label}
        </button>
      ))}
    </nav>
  );
}

export function ConnBadge({ status }: { status: ConnStatus }) {
  const t = useT();
  return <span className={`conn conn-${status}`}>{t(`conn.${status}`)}</span>;
}

export function Swatch({ color }: { color: string }) {
  return <span className="swatch" style={{ background: color }} />;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

/** Prominent banner on every staff/caster page of a sandbox (rehearsal) event. */
export function RehearsalBanner() {
  const t = useT();
  return (
    <div className="rehearsal" role="note">
      <strong>{t('rehearsal.banner')}</strong>
      <span className="rehearsal-note">{t('rehearsal.note')}</span>
    </div>
  );
}

/** Full-page notice for a rehearsal event past its expiry (server answered 410 `expired`). */
export function ExpiredNotice() {
  const t = useT();
  return (
    <main className="expired">
      <div className="card stack">
        <h1>{t('expired.title')}</h1>
        <p className="muted">{t('expired.body')}</p>
      </div>
    </main>
  );
}
