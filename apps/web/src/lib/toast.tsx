import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { translateError, useLang } from '../i18n';
import { ApiError } from './api';

type Kind = 'info' | 'error' | 'success';
interface Toast {
  id: number;
  kind: Kind;
  text: string;
}

interface ToastCtx {
  push: (kind: Kind, text: string) => void;
  /** Show any thrown error as a translated toast. */
  error: (e: unknown) => void;
}

const Ctx = createContext<ToastCtx | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const lang = useLang();

  const push = useCallback((kind: Kind, text: string) => {
    const id = nextId.current++;
    setToasts((ts) => [...ts.slice(-4), { id, kind, text }]);
    setTimeout(() => setToasts((ts) => ts.filter((t) => t.id !== id)), kind === 'error' ? 6000 : 3000);
  }, []);

  const error = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError) {
        const msg = translateError(lang, e.code);
        push('error', e.index !== undefined ? `${msg} (#${e.index + 1})` : msg);
      } else push('error', e instanceof Error ? e.message : String(e));
    },
    [lang, push],
  );

  const value = useMemo(() => ({ push, error }), [push, error]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`} onClick={() => setToasts((ts) => ts.filter((x) => x.id !== t.id))}>
            {t.text}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export function useToast(): ToastCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('ToastProvider missing');
  return c;
}
