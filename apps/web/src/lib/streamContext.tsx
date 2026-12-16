import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { canConfigure, type Role } from '@dto/core';
import type { EventStream } from './useEventStream';

const Ctx = createContext<EventStream | null>(null);

export function StreamProvider({ stream, children }: { stream: EventStream; children: ReactNode }) {
  return <Ctx.Provider value={stream}>{children}</Ctx.Provider>;
}

export function useStream(): EventStream {
  const s = useContext(Ctx);
  if (!s) throw new Error('StreamProvider missing');
  return s;
}

export const useRole = (): Role | null => useStream().me?.role ?? null;
export const useIsOperator = (): boolean => {
  const r = useRole();
  return r !== null && canConfigure(r);
};

/** Re-render every `ms` while `active`; returns Date.now(). */
export function useNow(ms: number, active = true): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms, active]);
  return now;
}
