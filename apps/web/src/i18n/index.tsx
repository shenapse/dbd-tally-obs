import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { Lang } from '@dto/core';
import { en, type MessageKey } from './en';
import { ja } from './ja';

export type { MessageKey };
export type Vars = Record<string, string | number>;
export type TFn = (key: MessageKey, vars?: Vars) => string;

const DICTS: Record<Lang, Record<MessageKey, string>> = { en, ja };
const STORAGE_KEY = 'dto.lang';

/** English ordinal: 1 → "1st", 2 → "2nd", 11 → "11th". */
export function ordinal(n: number): string {
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix}`;
}

/**
 * Translate without React (used by overlays, whose language is chosen by the caster).
 * `{name}` is replaced by the value; `{name:ord}` by its English ordinal ("1st half").
 */
export function translate(lang: Lang, key: MessageKey, vars?: Vars): string {
  let s: string = DICTS[lang][key] ?? en[key] ?? key;
  if (vars)
    for (const [k, v] of Object.entries(vars)) {
      if (typeof v === 'number') s = s.replaceAll(`{${k}:ord}`, ordinal(v));
      s = s.replaceAll(`{${k}}`, String(v));
    }
  return s;
}

/** Translate an API error code, falling back to a generic message with the code. */
export function translateError(lang: Lang, code: string): string {
  const key = `err.${code}` as MessageKey;
  return key in en ? translate(lang, key) : translate(lang, 'err.unknown', { code });
}

function initialLang(): Lang {
  try {
    const s = localStorage.getItem(STORAGE_KEY);
    if (s === 'en' || s === 'ja') return s;
  } catch {
    /* storage unavailable */
  }
  return typeof navigator !== 'undefined' && navigator.language.startsWith('ja') ? 'ja' : 'en';
}

interface I18nCtx {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: TFn;
}

const Ctx = createContext<I18nCtx | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(initialLang);
  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try {
      localStorage.setItem(STORAGE_KEY, l);
    } catch {
      /* ignore */
    }
    document.documentElement.lang = l;
  }, []);
  const t = useCallback<TFn>((key, vars) => translate(lang, key, vars), [lang]);
  const value = useMemo(() => ({ lang, setLang, t }), [lang, setLang, t]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n(): I18nCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('I18nProvider missing');
  return c;
}

export const useT = (): TFn => useI18n().t;
export const useLang = (): Lang => useI18n().lang;
