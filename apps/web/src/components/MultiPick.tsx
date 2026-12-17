import { useEffect, useRef, useState } from 'react';
import { matchesVocab, text, type VocabEntry } from '@dto/core';
import { useI18n } from '../i18n';
import { byName } from '../lib/format';

/** Dropdown for ticking any number of vocabulary entries, with a search box. Stays open while ticking. */
export function MultiPick({
  label,
  options,
  selected,
  onChange,
}: {
  label: string;
  options: readonly VocabEntry[];
  selected: ReadonlySet<string>;
  /** Called with the ids to add or remove. */
  onChange: (ids: string[], on: boolean) => void;
}) {
  const { t, lang } = useI18n();
  const [q, setQ] = useState('');
  const ref = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current?.open && !ref.current.contains(e.target as Node)) ref.current.open = false;
    };
    // On the document: focus may have left the panel (e.g. "Select all" disables itself when clicked).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !ref.current?.open) return;
      ref.current.open = false;
      ref.current.querySelector('summary')?.focus();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const shown = options.filter((o) => matchesVocab(o, q)).sort(byName(lang));
  const ids = shown.map((o) => o.id);
  return (
    <details
      ref={ref}
      className="multipick"
      onToggle={(e) => !e.currentTarget.open && setQ('')}
    >
      <summary>{label}</summary>
      <div className="multipick-panel">
        <div className="row">
          <input
            type="search"
            className="grow"
            value={q}
            placeholder={t('pools.search')}
            aria-label={`${label}: ${t('pools.search')}`}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
          />
          <button type="button" className="btn-sm" disabled={ids.every((id) => selected.has(id))} onClick={() => onChange(ids, true)}>
            {t('pools.selectAll')}
          </button>
          <button type="button" className="btn-sm" disabled={!ids.some((id) => selected.has(id))} onClick={() => onChange(ids, false)}>
            {t('common.clear')}
          </button>
        </div>
        <div className="multipick-scroll">
          <div className="multipick-list">
            {shown.map((o) => (
              <label key={o.id} className="check">
                <input type="checkbox" checked={selected.has(o.id)} onChange={(e) => onChange([o.id], e.target.checked)} />
                {text(o.name, lang)}
              </label>
            ))}
          </div>
          {!shown.length && <span className="muted">{t('pools.noMatch')}</span>}
        </div>
      </div>
    </details>
  );
}
