import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { LANGS, type I18nText } from '@dto/core';
import { useI18n, useT } from '../i18n';
import { fmtDateTime, fmtRemaining } from '../lib/format';
import { useNow } from '../lib/streamContext';
import type { ConnStatus } from '../lib/useEventStream';

export function LangToggle() {
  const { lang, setLang } = useI18n();
  return (
    <div className="seg" role="group" aria-label="Language / 言語">
      {LANGS.map((l) => (
        <button key={l} type="button" className={l === lang ? 'on' : ''} onClick={() => setLang(l)} aria-pressed={l === lang}>
          {l === 'en' ? 'EN' : '日本語'}
        </button>
      ))}
    </div>
  );
}

export function CopyButton({ value, className, label }: { value: string; className?: string; /** Accessible name, e.g. "Copy matchup call". */ label?: string }) {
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
    <button type="button" className={className ?? 'btn-sm'} onClick={copy} aria-label={label && !done ? label : undefined} aria-live="polite">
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
        <input readOnly value={url} aria-label={label ?? url} onFocus={(e) => e.currentTarget.select()} className="mono grow" />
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

/**
 * Arrow-key navigation for a `role="tablist"` (WAI-ARIA tabs, automatic activation):
 * ←/→ (and ↑/↓) move to the previous/next enabled tab, Home/End to the first/last, and select it.
 */
export function onTabListKeyDown(e: KeyboardEvent<HTMLElement>) {
  const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
  if (!keys.includes(e.key)) return;
  const tabs = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)')];
  if (!tabs.length) return;
  const cur = tabs.indexOf(document.activeElement as HTMLButtonElement);
  if (cur < 0) return;
  e.preventDefault();
  const n = tabs.length;
  const next =
    e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (cur - 1 + n) % n : (cur + 1) % n;
  tabs[next]!.focus();
  tabs[next]!.click();
}

export const tabId = (prefix: string, id: string) => `${prefix}-tab-${id}`;
export const panelId = (prefix: string) => `${prefix}-panel`;

export function Tabs<K extends string>({
  tabs,
  active,
  onChange,
  label,
  idPrefix = 'main',
}: {
  tabs: TabDef<K>[];
  active: K;
  onChange: (k: K) => void;
  label?: string;
  idPrefix?: string;
}) {
  return (
    <nav className="tabs" role="tablist" aria-label={label} onKeyDown={onTabListKeyDown}>
      {tabs.map((tab) => (
        <button
          key={tab.id}
          id={tabId(idPrefix, tab.id)}
          role="tab"
          type="button"
          aria-selected={tab.id === active}
          aria-controls={panelId(idPrefix)}
          tabIndex={tab.id === active ? 0 : -1}
          className={tab.id === active ? 'on' : ''}
          onClick={() => onChange(tab.id)}
        >
          {tab.label}
        </button>
      ))}
    </nav>
  );
}

export function ConnBadge({ status }: { status: ConnStatus }) {
  const t = useT();
  return (
    <span className={`conn conn-${status}`} role="status" aria-live="polite">
      {t(`conn.${status}`)}
    </span>
  );
}

export function Swatch({ color }: { color: string }) {
  return <span className="swatch" style={{ background: color }} />;
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

/** Prominent banner on every staff/caster page of a sandbox (rehearsal) event, with the time left. */
export function RehearsalBanner({ expiresAt }: { expiresAt?: number | null }) {
  const { t, lang } = useI18n();
  const now = useNow(30_000, !!expiresAt);
  return (
    <div className="rehearsal" role="note">
      <strong>{t('rehearsal.banner')}</strong>
      {expiresAt ? (
        <span className="rehearsal-expiry" title={fmtDateTime(expiresAt, lang)}>
          {t('rehearsal.expiresIn', { t: fmtRemaining(expiresAt, now, lang), at: fmtDateTime(expiresAt, lang) })}
        </span>
      ) : null}
      <span className="rehearsal-note">{t('rehearsal.note')}</span>
    </div>
  );
}

/**
 * Full-page notice for an event that is gone: a rehearsal past its expiry (410 `expired`) or an
 * event deleted by the admin or the organizer (410 `deleted`).
 */
export function ExpiredNotice({ kind = 'expired' }: { kind?: 'expired' | 'deleted' }) {
  const t = useT();
  return (
    <main className="expired">
      <div className="card stack">
        <h1>{t(`${kind}.title`)}</h1>
        <p className="muted">{t(`${kind}.body`)}</p>
      </div>
    </main>
  );
}

// ---------------- collapsible sections ----------------

/** Open/closed choice of each collapsible section. A view preference, so it is kept per browser. */
const SECTIONS_KEY = 'dto.sections.open';

function loadSections(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(SECTIONS_KEY);
    const p: unknown = raw ? JSON.parse(raw) : null;
    if (p && typeof p === 'object') return Object.fromEntries(Object.entries(p).filter(([, v]) => typeof v === 'boolean')) as Record<string, boolean>;
  } catch {
    /* storage unavailable or bad value */
  }
  return {};
}

function saveSection(id: string, open: boolean) {
  try {
    localStorage.setItem(SECTIONS_KEY, JSON.stringify({ ...loadSections(), [id]: open }));
  } catch {
    /* ignore */
  }
}

/**
 * A section that folds to its heading line. Its content stays mounted while folded, so drafts and picks
 * are kept. `id` names the section for the remembered choice; `extra` sits on the heading line and is
 * seen folded too (e.g. a status or "unsaved" tag).
 */
export function Collapsible({
  id,
  title,
  extra,
  defaultOpen = false,
  heading = 'h2',
  className = 'card',
  children,
}: {
  id: string;
  title: ReactNode;
  extra?: ReactNode;
  defaultOpen?: boolean;
  heading?: 'h2' | 'h3';
  className?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => loadSections()[id] ?? defaultOpen);
  const H = heading;
  return (
    <details
      className={`collapsible ${className}`}
      open={open}
      onToggle={(e) => {
        const next = e.currentTarget.open;
        if (next === open) return;
        setOpen(next);
        saveSection(id, next);
      }}
    >
      <summary>
        <H>{title}</H>
        {extra}
      </summary>
      <div className="stack">{children}</div>
    </details>
  );
}
