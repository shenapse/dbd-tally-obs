import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AuthMeResponse } from '@dto/core';
import { accountApi } from './api';
import { useToast } from './toast';

interface Session {
  /** null until loaded (also when loading failed; `reload` tries again). */
  me: AuthMeResponse | null;
  failed: boolean;
  reload: () => Promise<void>;
  logout: () => Promise<void>;
}

const Ctx = createContext<(Session & { ensure: () => void }) | null>(null);

/** The login session. Loaded when a page first asks for it, so overlays and link pages never do. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const [me, setMe] = useState<AuthMeResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const asked = useRef(false);

  const reload = useCallback(async () => {
    asked.current = true;
    try {
      setMe(await accountApi.me());
      setFailed(false);
    } catch (e) {
      setFailed(true);
      toastRef.current.error(e);
    }
  }, []);
  const ensure = useCallback(() => {
    if (!asked.current) void reload();
  }, [reload]);
  const logout = useCallback(async () => {
    try {
      await accountApi.logout();
      location.assign('/');
    } catch (e) {
      toastRef.current.error(e);
    }
  }, []);
  const value = useMemo(() => ({ me, failed, reload, logout, ensure }), [me, failed, reload, logout, ensure]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): Session {
  const s = useContext(Ctx);
  if (!s) throw new Error('SessionProvider missing');
  const { ensure } = s;
  useEffect(() => ensure(), [ensure]);
  return s;
}

// ---- Login round trip ----

const STASH = 'dto.afterLogin';
interface Stash {
  path: string;
  hash: string;
}

function readStash(): Stash | null {
  try {
    return JSON.parse(sessionStorage.getItem(STASH) ?? 'null') as Stash | null;
  } catch {
    return null;
  }
}

/**
 * Go to Discord and come back to this page. The fragment (invite or link token) must not reach any
 * server, so it waits in this tab instead of in the URL. After a failed login (which ends on "/"),
 * trying again still leads to the page the user came from.
 */
export function startLogin(): void {
  const here: Stash = { path: location.pathname + location.search, hash: location.hash };
  const target = (loginError() && readStash()) || here;
  sessionStorage.setItem(STASH, JSON.stringify(target));
  location.assign(`/api/auth/discord/login?next=${encodeURIComponent(target.path)}`);
}

/** The reason a login just failed, from the URL. */
export const loginError = (): string | null => new URLSearchParams(location.search).get('login_error');

/** On app start: put back the fragment of the page the login started from. */
export function restoreAfterLogin(): void {
  if (loginError()) return;
  const s = readStash();
  sessionStorage.removeItem(STASH);
  if (s?.hash && !location.hash && s.path === location.pathname + location.search) {
    history.replaceState(history.state, '', s.path + s.hash);
  }
}
