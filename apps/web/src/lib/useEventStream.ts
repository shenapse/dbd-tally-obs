import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  isStaff,
  Projector,
  type ActorInfo,
  type CasterResponse,
  type ClaimInfo,
  type EventInput,
  type LogEntry,
  type LogResponse,
  type MeResponse,
  type TournamentState,
  type WsClientMessage,
  type WsServerMessage,
} from '@dto/core';
import { ApiError, eventApi, type EventApi } from './api';
import { useToast } from './toast';

export type ConnStatus = 'connecting' | 'open' | 'closed' | 'unauthorized' | 'expired';

export interface EventStream {
  eventId: string;
  token: string;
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
const ACTOR_REFETCH_MS = 1500;

function wsUrl(eventId: string): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/api/e/${encodeURIComponent(eventId)}/ws`;
}

/**
 * Live event log over WebSocket. Keeps a core Projector in sync, reconnecting with
 * `after = cursor` so only missing entries are resent. The server decides what this
 * link may see (delayed readers get only entries up to their cursor).
 */
export function useEventStream(eventId: string, token: string): EventStream {
  const toast = useToast();
  const api = useMemo(() => eventApi(eventId, token), [eventId, token]);
  const projRef = useRef<Projector>(new Projector());
  const [version, setVersion] = useState(0);
  const [status, setStatus] = useState<ConnStatus>('connecting');
  const [me, setMe] = useState<MeResponse | null>(null);
  const [claims, setClaims] = useState<ClaimInfo[]>([]);
  const [caster, setCasterState] = useState<CasterResponse | null>(null);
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

  useEffect(() => {
    projRef.current = new Projector();
    bump();
    let ws: WebSocket | null = null;
    let stopped = false;
    let retry = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pingTimer: ReturnType<typeof setInterval> | undefined;

    const send = (m: WsClientMessage) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));

    const connect = () => {
      if (stopped) return;
      setStatus((s) => (s === 'unauthorized' ? s : retry === 0 ? 'connecting' : 'closed'));
      const sock = new WebSocket(wsUrl(eventId));
      ws = sock;
      sock.onopen = () => send({ type: 'auth', token, after: projRef.current.cursor });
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
            syncClock(msg.serverNow);
            // Fallbacks in case the server does not push these right after auth.
            if (msg.me.role === 'caster') api.caster().then((c) => casterSeenAt.current === 0 && setCaster(c)).catch(() => {});
            if (isStaff(msg.me.role)) api.claims().then((c) => setClaims(c.claims)).catch(() => {});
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
          case 'error':
            if (msg.error === EXPIRED) {
              stopped = true;
              setStatus('expired');
              sock.close();
            } else if (AUTH_ERRORS.has(msg.error)) {
              stopped = true;
              setStatus('unauthorized');
              sock.close();
            } else toast.error(new Error(msg.message ?? msg.error));
            break;
          case 'pong':
            break;
        }
      };
      sock.onclose = (ev) => {
        if (ws === sock) ws = null;
        if (stopped) return;
        if (ev.reason === EXPIRED) {
          stopped = true;
          setStatus('expired');
          return;
        }
        if (ev.code === 4001 || ev.code === 1008) {
          stopped = true;
          setStatus('unauthorized');
          return;
        }
        setStatus('closed');
        retry++;
        // A failed upgrade (unknown or expired event) only shows up as 1006; probe over HTTP now and then.
        if (retry === 1 || retry % 3 === 2)
          api.me().catch((e: unknown) => {
            if (e instanceof ApiError && (e.status === 401 || e.status === 404 || e.status === 410)) {
              stopped = true;
              clearTimeout(retryTimer);
              setStatus(e.status === 410 || e.code === EXPIRED ? 'expired' : 'unauthorized');
            }
          });
        const delay = Math.min(15_000, 500 * 2 ** Math.min(retry, 5)) + Math.random() * 300;
        retryTimer = setTimeout(connect, delay);
      };
      sock.onerror = () => {
        /* onclose follows */
      };
    };

    connect();
    pingTimer = setInterval(() => send({ type: 'ping' }), PING_MS);
    const onOnline = () => {
      if (!ws && !stopped) {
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
  }, [eventId, token, api, applyLog, bump, setCaster, syncClock, toast]);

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
    actors,
    ahead,
    clockOffset,
    serverNow,
    append,
  };
}
