import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ERR_RATE_LIMITED,
  isStaff,
  WS_CLOSE,
  Projector,
  type ActorInfo,
  type CasterResponse,
  type ClaimInfo,
  type EventInput,
  type LogEntry,
  type LogResponse,
  type MeResponse,
  type PrivateInfo,
  type DiscordStatus,
  type TournamentState,
  type WsClientMessage,
  type WsServerMessage,
} from '@dto/core';
import { ApiError, eventApi, type EventApi } from './api';
import { useToast } from './toast';

export type ConnStatus = 'connecting' | 'open' | 'closed' | 'unauthorized' | 'noAccess' | 'expired' | 'deleted';

export interface EventStream {
  eventId: string;
  /** The link token, or null when working through the login session. */
  token: string | null;
  api: EventApi;
  status: ConnStatus;
  /** Bumped on every projection change; use as a memo dependency (state is mutated in place). */
  version: number;
  projector: Projector;
  state: TournamentState;
  entries: LogEntry[];
  me: MeResponse | null;
  claims: ClaimInfo[];
  setClaims: (c: ClaimInfo[]) => void;
  caster: CasterResponse | null;
  /** Link id → label/role for history and claims (staff only; loaded lazily). */
  actors: ReadonlyMap<string, ActorInfo>;
  setCaster: (c: CasterResponse) => void;
  /**
   * Staff-only private notes (participant call info). Always null for caster/api links: they never
   * request it and any pushed `private` message is dropped.
   */
  privateInfo: PrivateInfo | null;
  setPrivateInfo: (p: PrivateInfo) => void;
  /** Staff-only Discord status (pushed after auth); null until known and for caster/api links. */
  discord: DiscordStatus | null;
  setDiscord: (d: DiscordStatus) => void;
  /** Viewer is beyond its delay horizon (delayed readers only). */
  ahead: boolean;
  /** serverNow − Date.now() in ms. */
  clockOffset: number;
  serverNow: () => number;
  /** POST events. Errors are shown as toasts; resolves to the appended entries or null. */
  append: (events: EventInput[]) => Promise<LogEntry[] | null>;
}

/** Errors after which reconnecting is pointless (link revoked/reissued, unknown event). */
const AUTH_ERRORS = new Set(['unauthorized', 'revoked', 'reissued', 'unknown_event']);
const PING_MS = 25_000;
/** Rehearsal (sandbox) event past its expiry: the server answers 410 `expired`. */
const EXPIRED = 'expired';
/** Event deleted by the admin or the organizer: the server answers 410 `deleted`. */
const DELETED = 'deleted';
const ACTOR_REFETCH_MS = 1500;
/** Close codes meaning "slow down": the server's own (4008) and the standard 1013 Try Again Later. */
const RATE_LIMIT_CLOSE = new Set<number>([WS_CLOSE.rateLimited, 1013]);
const RATE_LIMITED = ERR_RATE_LIMITED;
/** Wait at least this long after a rate-limit signal that carries no Retry-After. */
const RATE_LIMIT_DEFAULT_MS = 10_000;

/** A WS error message may carry the wait as seconds ("retry after 12" / "12"); otherwise use the default. */
function retryAfterMs(message: string | undefined): number {
  const n = message ? Number(/(\d+(?:\.\d+)?)/.exec(message)?.[1]) : NaN;
  return Number.isFinite(n) && n > 0 && n < 3600 ? n * 1000 : RATE_LIMIT_DEFAULT_MS;
}

function wsUrl(eventId: string, session: boolean): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/api/e/${encodeURIComponent(eventId)}/ws${session ? '?session=1' : ''}`;
}

/**
 * Live event log over WebSocket. Keeps a core Projector in sync, reconnecting with
 * `after = cursor` so only missing entries are resent. The server decides what this
 * link may see (delayed readers get only entries up to their cursor).
 * `token`: a link token, or null to use the login session.
 */
export function useEventStream(eventId: string, token: string | null): EventStream {
  const toast = useToast();
  // The toast API changes identity with the UI language; keep it out of the socket effect's deps.
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const api = useMemo(() => eventApi(eventId, token), [eventId, token]);
  const projRef = useRef<Projector>(new Projector());
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState<ConnStatus>('connecting');
  const [me, setMe] = useState<MeResponse | null>(null);
  const [claims, setClaims] = useState<ClaimInfo[]>([]);
  const [caster, setCasterState] = useState<CasterResponse | null>(null);
  const [privateInfo, setPrivateInfoState] = useState<PrivateInfo | null>(null);
  const [discord, setDiscordState] = useState<DiscordStatus | null>(null);
  const roleRef = useRef<MeResponse['role'] | null>(null);
  const [ahead, setAhead] = useState(false);
  const offsetRef = useRef(0);
  const [clockOffset, setClockOffset] = useState(0);
  const casterSeenAt = useRef(0);
  const [actors, setActors] = useState<ReadonlyMap<string, ActorInfo>>(() => new Map());
  /** Actor ids already looked up (known or not), so unknown ids never cause a fetch loop. */
  const askedActors = useRef(new Set<string>());
  const scannedEntries = useRef(0);

  const bump = useCallback(() => setVersion((v) => v + 1), []);

  const syncClock = useCallback((serverNow: number | undefined) => {
    if (typeof serverNow !== 'number') return;
    const off = serverNow - Date.now();
    // Smooth small jitter; jump on large differences.
    const next = Math.abs(off - offsetRef.current) > 2000 ? off : offsetRef.current * 0.7 + off * 0.3;
    offsetRef.current = next;
    setClockOffset(Math.round(next));
  }, []);

  const applyLog = useCallback(
    (msg: LogResponse) => {
      const p = projRef.current;
      if (msg.reset) p.reset(msg.entries);
      else {
        if (msg.cursor < p.cursor) p.truncate(msg.cursor);
        if (msg.entries.length) p.append(msg.entries);
      }
      if (typeof msg.ahead === 'boolean') setAhead(msg.ahead);
      syncClock(msg.serverNow);
      bump();
    },
    [bump, syncClock],
  );

  const setCaster = useCallback(
    (c: CasterResponse) => {
      casterSeenAt.current = Date.now();
      setCasterState(c);
      setAhead(c.ahead);
      syncClock(c.serverNow);
    },
    [syncClock],
  );

  const setPrivateInfo = useCallback((p: PrivateInfo) => {
    // Defensive: only staff may ever hold private notes in memory.
    if (roleRef.current && isStaff(roleRef.current)) setPrivateInfoState(p);
  }, []);
  const setDiscord = useCallback((d: DiscordStatus) => {
    if (roleRef.current && isStaff(roleRef.current)) setDiscordState(d);
  }, []);

  useEffect(() => {
    projRef.current = new Projector();
    bump();
    setPrivateInfoState(null);
    setDiscordState(null);
    roleRef.current = null;
    let ws: WebSocket | null = null;
    let stopped = false;
    let retry = 0;
    /** Do not reconnect before this time (ms epoch): set by rate-limit signals. */
    let notBefore = 0;
    const slowDown = (ms = RATE_LIMIT_DEFAULT_MS) => {
      const first = notBefore < Date.now();
      notBefore = Math.max(notBefore, Date.now() + ms);
      if (first) toastRef.current.error(new ApiError(429, RATE_LIMITED, undefined, undefined, Math.ceil(ms / 1000)));
    };
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pingTimer: ReturnType<typeof setInterval> | undefined;

    const send = (m: WsClientMessage) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));

    const connect = () => {
      if (stopped) return;
      setStatus((s) => (s === 'unauthorized' ? s : retry === 0 ? 'connecting' : 'closed'));
      const sock = new WebSocket(wsUrl(eventId, token === null));
      ws = sock;
      sock.onopen = () => send({ type: 'auth', ...(token !== null ? { token } : {}), after: projRef.current.cursor });
      sock.onmessage = (ev) => {
        let msg: WsServerMessage;
        try {
          msg = JSON.parse(String(ev.data)) as WsServerMessage;
        } catch {
          return;
        }
        switch (msg.type) {
          case 'welcome':
            retry = 0;
            setStatus('open');
            setMe(msg.me);
            roleRef.current = msg.me.role;
            if (!isStaff(msg.me.role)) {
              // The role may have changed since the last connection.
              setPrivateInfoState(null);
              setDiscordState(null);
              setClaims([]);
            }
            syncClock(msg.serverNow);
            // Fallbacks in case the server does not push these right after auth.
            if (msg.me.role === 'caster') api.caster().then((c) => casterSeenAt.current === 0 && setCaster(c)).catch(() => {});
            if (isStaff(msg.me.role)) {
              api.claims().then((c) => setClaims(c.claims)).catch(() => {});
              // Private notes: staff only. Older servers answer 404; then the texts work without notes.
              api
                .privateInfo()
                .then((p) => !stopped && setPrivateInfo(p))
                .catch((e: unknown) => {
                  if (e instanceof ApiError && e.status === 429) slowDown((e.retryAfter ?? 5) * 1000);
                });
            }
            break;
          case 'log':
            applyLog(msg);
            break;
          case 'claims':
            setClaims(msg.claims);
            break;
          case 'caster': {
            const { type: _t, ...rest } = msg;
            setCaster(rest);
            break;
          }
          case 'private': {
            const { type: _t, ...rest } = msg;
            setPrivateInfo(rest);
            break;
          }
          case 'discord': {
            const { type: _t, ...rest } = msg;
            setDiscord(rest);
            break;
          }
          case 'error':
            // The socket closes and reconnects with the new role (or finds there is none).
            if (msg.error === 'access_changed') toastRef.current.error(new ApiError(403, msg.error));
            else if (msg.error === RATE_LIMITED) slowDown(retryAfterMs(msg.message));
            else if (msg.error === EXPIRED || msg.error === DELETED) {
              stopped = true;
              setStatus(msg.error);
              sock.close();
            } else if (AUTH_ERRORS.has(msg.error)) {
              stopped = true;
              setStatus('unauthorized');
              sock.close();
            } else toastRef.current.error(new Error(msg.message ?? msg.error));
            break;
          case 'pong':
            break;
        }
      };
      sock.onclose = (ev) => {
        if (ws === sock) ws = null;
        if (stopped) return;
        if (ev.reason === DELETED || ev.code === WS_CLOSE.deleted) {
          stopped = true;
          setStatus('deleted');
          return;
        }
        if (ev.reason === EXPIRED || ev.code === WS_CLOSE.expired) {
          stopped = true;
          setStatus('expired');
          return;
        }
        if (ev.code === WS_CLOSE.unauthorized || ev.code === 1008) {
          stopped = true;
          setStatus('unauthorized');
          return;
        }
        if (RATE_LIMIT_CLOSE.has(ev.code) || ev.reason === RATE_LIMITED) slowDown();
        setStatus('closed');
        retry++;
        // A failed upgrade (unknown or expired event) only shows up as 1006; probe over HTTP now and then.
        if (retry === 1 || retry % 3 === 2)
          api.me().catch((e: unknown) => {
            if (e instanceof ApiError && (e.status === 401 || e.status === 403 || e.status === 404 || e.status === 410)) {
              stopped = true;
              clearTimeout(retryTimer);
              setStatus(e.code === DELETED ? 'deleted' : e.status === 410 || e.code === EXPIRED ? 'expired' : e.code === 'no_access' ? 'noAccess' : 'unauthorized');
            } else if (e instanceof ApiError && e.status === 429) {
              // Push the pending reconnect out to the server's Retry-After.
              slowDown((e.retryAfter ?? 5) * 1000);
              clearTimeout(retryTimer);
              retryTimer = setTimeout(connect, Math.max(0, notBefore - Date.now()) + Math.random() * 500);
            }
          });
        const backoff = Math.min(15_000, 500 * 2 ** Math.min(retry, 5)) + Math.random() * 300;
        retryTimer = setTimeout(connect, Math.max(backoff, notBefore - Date.now()));
      };
      sock.onerror = () => {
        /* onclose follows */
      };
    };

    connect();
    pingTimer = setInterval(() => send({ type: 'ping' }), PING_MS);
    const onOnline = () => {
      if (!ws && !stopped && Date.now() >= notBefore) {
        clearTimeout(retryTimer);
        connect();
      }
    };
    window.addEventListener('online', onOnline);
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      clearInterval(pingTimer);
      window.removeEventListener('online', onOnline);
      ws?.close();
    };
  }, [eventId, token, api, applyLog, bump, setCaster, setPrivateInfo, setDiscord, syncClock]);

  // Actor labels (staff): load once authenticated, and again when the log names an unknown link.
  const role = me?.role;
  const actorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const actorsRequested = useRef(false);
  useEffect(() => {
    actorsRequested.current = false;
    askedActors.current = new Set();
    scannedEntries.current = 0;
    setActors(new Map());
    return () => {
      if (actorTimer.current) clearTimeout(actorTimer.current);
      actorTimer.current = null;
    };
  }, [api]);
  useEffect(() => {
    if (!role || !isStaff(role)) return;
    const entries = projRef.current.entries;
    const first = !actorsRequested.current;
    let unknown = first;
    if (scannedEntries.current > entries.length) scannedEntries.current = 0;
    for (let i = scannedEntries.current; i < entries.length; i++) {
      const id = entries[i]!.actor;
      if (!askedActors.current.has(id)) {
        askedActors.current.add(id);
        unknown = true;
      }
    }
    scannedEntries.current = entries.length;
    if (!unknown || actorTimer.current) return;
    actorsRequested.current = true;
    actorTimer.current = setTimeout(
      () => {
        actorTimer.current = null;
        api
          .actors()
          .then((res) => {
            for (const a of res.actors) askedActors.current.add(a.linkId);
            setActors(new Map(res.actors.map((a) => [a.linkId, a])));
          })
          .catch(() => {
            /* older server or transient error: fall back to claim labels */
          });
      },
      first ? 0 : ACTOR_REFETCH_MS,
    );
  }, [role, version, api]);

  const append = useCallback(
    async (events: EventInput[]): Promise<LogEntry[] | null> => {
      if (!events.length) return [];
      try {
        const res = await api.append(events);
        // Apply immediately only when contiguous with what we hold; otherwise the socket delivers them.
        const p = projRef.current;
        if (res.entries.length && res.entries[0]!.seq === p.cursor + 1) {
          p.append(res.entries);
          bump();
        }
        return res.entries;
      } catch (e) {
        toast.error(e);
        return null;
      }
    },
    [api, bump, toast],
  );

  const serverNow = useCallback(() => Date.now() + offsetRef.current, []);
  const p = projRef.current;

  return {
    eventId,
    token,
    api,
    status,
    version,
    projector: p,
    state: p.state,
    entries: p.entries,
    me,
    claims,
    setClaims,
    caster,
    setCaster,
    privateInfo,
    setPrivateInfo,
    discord,
    setDiscord,
    actors,
    ahead,
    clockOffset,
    serverNow,
    append,
  };
}
