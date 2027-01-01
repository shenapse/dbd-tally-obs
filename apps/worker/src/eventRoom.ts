import { DurableObject } from 'cloudflare:workers';
import { z } from 'zod';
import {
  DEFAULT_CASTER_DELAY_MS,
  EXPORT_FORMAT,
  EventBatchSchema,
  EventInputSchema,
  ImportRequestSchema,
  MAX_DELAY_MS,
  OVERLAY_ANCHORS,
  OverlaySelectionSchema,
  overlayData,
  PrivateEventInfoSchema,
  PrivateMatchupInfoSchema,
  PrivateTeamInfoSchema,
  DiscordSendRequestSchema,
  DiscordWebhookRequestSchema,
  DISCORD_ERRORS,
  DISCORD_MAX_CHARS,
  charCount,
  discordMessage,
  discordPings,
  Projector,
  REHEARSAL_DEFAULT_TTL_HOURS,
  ROLES,
  SCENES,
  TOKEN_RE,
  WS_CLOSE,
  annotateUndone,
  authorize,
  defaultLayout,
  findExportLogError,
  defaultCasterState,
  effectiveCursor,
  horizonSeq,
  isStaff,
  nextReleaseAt,
  randomHex,
  reduce,
  revokeIndex,
  validateAgainstState,
  type ActorsResponse,
  type AdminActivityResponse,
  type ApiError,
  type CasterResponse,
  type CasterState,
  type ClaimInfo,
  type CreateLinkResponse,
  type EventInput,
  type ExportFile,
  type I18nText,
  type LinkInfo,
  type LogEntry,
  type LogResponse,
  type MeResponse,
  type Mode,
  type PrivateEventInfo,
  type PrivateInfo,
  type PrivateMatchupInfo,
  type PrivateTeamInfo,
  type DiscordSend,
  type DiscordSendResponse,
  type DiscordStatus,
  type OverlayData,
  type OverlaySelection,
  type Role,
  type UserEventRole,
  type SnapshotResponse,
  type TournamentState,
  type WsServerMessage,
} from '@dto/core';
import type { RoomUser } from './accounts';
import { linkToken, sha256Hex } from './auth';
import { FloodCounter, TokenBuckets } from './rateLimit';

// ---------------------------------------------------------------------------
// Types

interface Link {
  id: string;
  role: Role;
  tokenHash: string;
  label: string;
  delayMs: number;
  revoked: boolean;
  createdAt: number;
  /** Recreated by an import. Stays set after a reissue (the UI may still say "imported"). */
  imported: boolean;
  /**
   * Set for a logged-in user. Their history, claims and caster state hang on this row like on any
   * link, but it has no URL: they come in through the worker (USER_HEADER). `tokenHash` is a
   * placeholder, except for a caster who made an overlay token.
   */
  userId: string | null;
  /** Users: time of the last role change pushed by the worker (`syncUser`). */
  syncedAt: number;
  /** Role links of casters: hash of the read-only overlay token, if one was made. */
  overlayHash: string | null;
}

/** Internal request header: the logged-in user (URI-encoded RoomUser JSON), set by the worker only. */
export const USER_HEADER = 'X-Dto-User';

/** Who makes a request: a link token, or a logged-in user the worker has checked. */
export type Caller = { token: string | null } | { user: RoomUser };

/** token_hash of a user row without an overlay token (never equals a SHA-256 hex string). */
const noToken = (userId: string) => `user:${userId}`;

interface Claim {
  linkId: string;
  since: number;
}

/** What a reader may see right now. */
interface View {
  /** Last visible seq. */
  cursor: number;
  /** Delay horizon (delayed readers only). */
  horizon?: number;
  ahead?: boolean;
  /** Reader delay; > 0 means entries undone within the delay window are pre-hidden (undoneBy hints). */
  delayMs?: number;
}

/** Per-socket state that survives hibernation (keep it small: ≤ 2 KiB). */
type Attachment =
  | { authed: false; deadline: number; /** Opened with a login: this user's row. */ userLinkId?: string }
  | {
      authed: true;
      linkId: string;
      role: Role;
      /** Last cursor sent to this socket. */
      sent: number;
      /** Last horizon sent (delayed readers). */
      hz: number;
      /** api role: delay applied to this socket. */
      delayMs: number;
      /** Opened with a login session (not with a token). */
      session?: boolean;
      /** Opened with a read-only overlay token. */
      readOnly?: boolean;
      /** Gets `overlay` messages (with this selection) instead of the log. */
      overlay?: OverlaySelection;
    };
type AuthedAttachment = Extract<Attachment, { authed: true }>;

export interface InitRequest {
  eventId: string;
  name: I18nText;
  mode: Mode;
  sandbox?: boolean;
  /** Sandbox events: ms epoch of expiry (as registered). */
  expiresAt?: number | null;
  /** The logged-in creator. Without one, the room gets an organizer link (as before accounts existed). */
  owner?: RoomUser;
}

/** Result of an RPC call from the worker: either a value or an HTTP error to relay. */
export type RpcResult<T> = { ok: true; value: T } | { ok: false; status: number; body: ApiError };

/** What a rehearsal copy needs from its source event. */
export interface CopySource {
  state: TournamentState;
  links: LinkInfo[];
  /** Event-level private notes (copied into the rehearsal; matchup notes are not). */
  privateEvent: PrivateEventInfo;
  /** Discord mentions per team (copied; the webhook URL is not). */
  privateTeams: Record<string, PrivateTeamInfo>;
}

/** Initialise a new room from a list of events (rehearsal copies). */
export interface SeedRequest {
  eventId: string;
  /** Appended as the room's log, authored by the new organizer link. */
  events: EventInput[];
  /** Extra links to create with fresh tokens. */
  links: { role: Role; label: string; delayMs: number }[];
  /** ms epoch of expiry (sandbox), stored for /me. */
  expiresAt?: number | null;
  /** Event-level private notes to start with. */
  privateEvent?: PrivateEventInfo;
  /** Discord mentions per team to start with (only for teams in `events`). */
  privateTeams?: Record<string, PrivateTeamInfo>;
  /** As in InitRequest. */
  owner?: RoomUser;
}
export interface SeedResult {
  /** Absent when the room has an `owner`. */
  organizer?: { linkId: string; token: string };
  links: CreateLinkResponse[];
}

export interface ImportResult {
  name: I18nText;
  mode: Mode;
  sandbox: boolean;
  /** ms epoch of expiry (sandbox imports), else null. */
  expiresAt: number | null;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiError,
    readonly headers: Record<string, string> = {},
  ) {
    super(body.error);
  }
}

const fail = (status: number, error: string, extra: Omit<ApiError, 'error'> = {}): never => {
  throw new HttpError(status, { error, ...extra });
};

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers } });

// ---------------------------------------------------------------------------
// Request schemas (worker-local)

const idSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

const ClaimRequestSchema = z.object({ matchupId: idSchema, force: z.boolean().optional() });

const CreateLinkSchema = z.object({
  role: z.enum(ROLES as unknown as [Role, ...Role[]]),
  label: z.string().trim().min(1).max(80),
  delayMs: z.number().int().min(0).max(MAX_DELAY_MS).optional(),
});

const CasterPatchSchema = z.object({
  patch: z
    .object({
      matchupId: z.string().max(64).nullable().optional(),
      focusId: z.string().max(64).nullable().optional(),
      scene: z.enum(SCENES).optional(),
      lang: z.enum(['en', 'ja']).optional(),
      visible: z.boolean().optional(),
      delayMs: z.number().int().min(0).max(MAX_DELAY_MS).optional(),
      mode: z.enum(['follow', 'hold']).optional(),
      holdCursor: z.number().int().min(0).optional(),
      /** Full layout object (no partial layout patches). */
      layout: z
        .object({
          anchor: z.enum(OVERLAY_ANCHORS),
          offsetX: z.number().int().min(0).max(400),
          offsetY: z.number().int().min(0).max(400),
          scale: z.number().int().min(50).max(150),
        })
        .strict()
        .optional(),
    })
    .strict(),
  confirm: z.boolean().optional(),
});

const CasterStepSchema = z.object({
  count: z.union([z.number().int().min(1).max(1_000_000), z.literal('all')]).optional(),
  confirm: z.boolean().optional(),
});

/** Unauthenticated sockets must authenticate within this window. */
export const WS_AUTH_TIMEOUT_MS = 10_000;
/** Max log entries per WebSocket message. */
export const WS_CHUNK = 500;
const SNAPSHOT_CACHE = 8;

/** Request body caps (bytes) per route. */
export const BODY_LIMITS = {
  events: 1_000_000,
  small: 4 * 1024,
  privateEvent: 256 * 1024,
  privateMatchup: 4 * 1024,
  privateTeam: 8 * 1024,
  discordSend: 16 * 1024,
} as const;

/** Discord sends per link: token bucket (burst, refill per second). Discord's own limits apply too. */
export const DISCORD_SEND_BURST = 30;
export const DISCORD_SEND_PER_SEC = 0.5;
/** Discord rate limits up to this long are waited out by the server; longer ones go back to the client. */
export const DISCORD_MAX_SERVER_WAIT_MS = 3_000;
/** Send records kept per event. */
export const DISCORD_SENDS_KEPT = 1_000;
const DISCORD_TIMEOUT_MS = 10_000;

/** Appends per link: token bucket (burst, refill per second). */
export const APPEND_BURST = 50;
export const APPEND_PER_SEC = 10;
/** Client WebSocket messages per socket per second before the socket is closed. */
export const WS_MAX_MSGS_PER_SEC = 20;
/** Close code for sockets that flood. */
export const WS_CLOSE_RATE_LIMITED = 4008;

const HOUR_MS = 3_600_000;
const PRIVATE_EVENT_KEY = 'event';
const PRIVATE_MATCHUP_PREFIX = 'matchup:';
const PRIVATE_TEAM_PREFIX = 'team:';
/** Secret: in private_kv, but never part of PrivateInfo. */
const DISCORD_WEBHOOK_KEY = 'discord:webhook';

interface StoredWebhook {
  url: string;
  name?: string;
  channelId?: string;
}

// ---------------------------------------------------------------------------

/**
 * One Durable Object per event. Owns the append-only log, role links, claims and
 * caster state, and enforces per-reader delay so delayed readers never receive
 * entries beyond their cursor.
 */
export class EventRoom extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  private proj: Projector | null = null;
  private linkCache: Map<string, Link> | null = null;
  private claimCache: Map<string, Claim> | null = null;
  private casterCache = new Map<string, CasterState>();
  private privateCache: PrivateInfo | null = null;
  /** Reduced state per cursor. A log prefix never changes, so entries never go stale. */
  private snapshots = new Map<string, TournamentState>();
  /** Append rate per link (in memory; resets on eviction). Tests may tune burst/perSec. */
  readonly appendBuckets = new TokenBuckets(APPEND_BURST, APPEND_PER_SEC);
  /** Client messages per socket (in memory). */
  readonly wsFlood = new FloodCounter<WebSocket>(WS_MAX_MSGS_PER_SEC);
  /** Discord sends per link (in memory). */
  readonly discordBuckets = new TokenBuckets(DISCORD_SEND_BURST, DISCORD_SEND_PER_SEC);
  /** Calls being sent right now (matchupId + callKey), so two staff can't send one call twice at once. */
  private discordInFlight = new Set<string>();
  /** Test hook: outbound requests to Discord. */
  discordFetch: (input: string, init?: RequestInit) => Promise<Response> = (input, init) => fetch(input, init);
  /** Test hook: how the server waits out a short Discord rate limit. */
  discordSleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms));

  /** Test hook: added to the wall clock. */
  clockOffsetMs = 0;
  /** Storage was wiped by `purge()`; this instance must not touch SQL any more. */
  private purged = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS log (
        seq INTEGER PRIMARY KEY, ts INTEGER NOT NULL, actor TEXT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS links (
        id TEXT PRIMARY KEY, role TEXT NOT NULL, token_hash TEXT NOT NULL, label TEXT NOT NULL,
        delay_ms INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS links_token ON links (token_hash);
      CREATE TABLE IF NOT EXISTS claims (matchup_id TEXT PRIMARY KEY, link_id TEXT NOT NULL, since INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS caster_state (link_id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS private_kv (key TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS discord_sends (
        id TEXT PRIMARY KEY, ts INTEGER NOT NULL, actor TEXT NOT NULL, matchup_id TEXT NOT NULL,
        call_key TEXT NOT NULL, label TEXT NOT NULL, message_id TEXT, rehearsal INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS discord_sends_ts ON discord_sends (ts);
    `);
    // Rooms created before links.imported existed.
    const cols = this.sql.exec<{ name: string }>('PRAGMA table_info(links)').toArray();
    if (!cols.some((c) => c.name === 'imported')) {
      this.sql.exec('ALTER TABLE links ADD COLUMN imported INTEGER NOT NULL DEFAULT 0');
    }
    // Rooms created before logins existed.
    if (!cols.some((c) => c.name === 'user_id')) {
      this.sql.exec('ALTER TABLE links ADD COLUMN user_id TEXT');
      this.sql.exec('ALTER TABLE links ADD COLUMN synced_at INTEGER NOT NULL DEFAULT 0');
    }
    // Rooms created before role links could have an overlay token.
    if (!cols.some((c) => c.name === 'overlay_hash')) this.sql.exec('ALTER TABLE links ADD COLUMN overlay_hash TEXT');
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'));
  }

  /** Server clock (ms). Overridable in tests. */
  now(): number {
    return Date.now() + this.clockOffsetMs;
  }

  // -------------------------------------------------------------------------
  // Lazy-loaded state

  private projector(): Projector {
    if (!this.proj) {
      const rows = this.sql.exec<{ seq: number; ts: number; actor: string; type: string; payload: string }>(
        'SELECT seq, ts, actor, type, payload FROM log ORDER BY seq',
      );
      const entries: LogEntry[] = [];
      for (const r of rows) {
        entries.push({ seq: r.seq, ts: r.ts, actor: r.actor, type: r.type, payload: JSON.parse(r.payload) } as LogEntry);
      }
      this.proj = new Projector(entries);
    }
    return this.proj;
  }

  private get entries(): readonly LogEntry[] {
    return this.projector().entries;
  }

  private get head(): number {
    return this.projector().cursor;
  }

  private links(): Map<string, Link> {
    if (!this.linkCache) {
      this.linkCache = new Map();
      const rows = this.sql.exec<{
        id: string;
        role: string;
        token_hash: string;
        label: string;
        delay_ms: number;
        revoked: number;
        created_at: number;
        imported: number;
        user_id: string | null;
        synced_at: number;
        overlay_hash: string | null;
      }>('SELECT * FROM links ORDER BY created_at, id');
      for (const r of rows) {
        this.linkCache.set(r.id, {
          id: r.id,
          role: r.role as Role,
          tokenHash: r.token_hash,
          label: r.label,
          delayMs: r.delay_ms,
          revoked: !!r.revoked,
          createdAt: r.created_at,
          imported: !!r.imported,
          userId: r.user_id,
          syncedAt: r.synced_at,
          overlayHash: r.overlay_hash,
        });
      }
    }
    return this.linkCache;
  }

  private claims(): Map<string, Claim> {
    if (!this.claimCache) {
      this.claimCache = new Map();
      for (const r of this.sql.exec<{ matchup_id: string; link_id: string; since: number }>('SELECT * FROM claims')) {
        this.claimCache.set(r.matchup_id, { linkId: r.link_id, since: r.since });
      }
    }
    return this.claimCache;
  }

  private meta(key: string): string | null {
    const row = this.sql.exec<{ value: string }>('SELECT value FROM meta WHERE key = ?', key).toArray()[0];
    return row?.value ?? null;
  }

  private casterState(linkId: string): CasterState {
    let cs = this.casterCache.get(linkId);
    if (!cs) {
      const row = this.sql.exec<{ json: string }>('SELECT json FROM caster_state WHERE link_id = ?', linkId).toArray()[0];
      if (row) {
        const stored = JSON.parse(row.json) as Partial<CasterState>;
        // States saved before `layout` existed get the default layout.
        cs = { ...defaultCasterState(), ...stored, layout: { ...defaultLayout(), ...stored.layout } };
      } else cs = defaultCasterState(this.links().get(linkId)?.delayMs ?? DEFAULT_CASTER_DELAY_MS);
      this.casterCache.set(linkId, cs);
    }
    return cs;
  }

  /** Private staff notes (never part of the log). */
  private privateInfo(): PrivateInfo {
    if (!this.privateCache) {
      const info: PrivateInfo = { event: {}, matchups: {}, teams: {} };
      for (const r of this.sql.exec<{ key: string; json: string }>('SELECT key, json FROM private_kv ORDER BY key')) {
        if (r.key === PRIVATE_EVENT_KEY) info.event = JSON.parse(r.json) as PrivateEventInfo;
        else if (r.key.startsWith(PRIVATE_MATCHUP_PREFIX)) {
          info.matchups[r.key.slice(PRIVATE_MATCHUP_PREFIX.length)] = JSON.parse(r.json) as PrivateMatchupInfo;
        } else if (r.key.startsWith(PRIVATE_TEAM_PREFIX)) {
          info.teams[r.key.slice(PRIVATE_TEAM_PREFIX.length)] = JSON.parse(r.json) as PrivateTeamInfo;
        }
      }
      this.privateCache = info;
    }
    return this.privateCache;
  }

  /** Replace (or, if empty, delete) one private-notes key. */
  private putPrivate(key: string, value: object): void {
    if (Object.keys(value).length === 0) this.sql.exec('DELETE FROM private_kv WHERE key = ?', key);
    else {
      this.sql.exec(
        'INSERT INTO private_kv (key, json) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET json = excluded.json',
        key,
        JSON.stringify(value),
      );
    }
    this.privateCache = null;
  }

  private saveCasterState(linkId: string, cs: CasterState): void {
    this.sql.exec(
      'INSERT INTO caster_state (link_id, json) VALUES (?, ?) ON CONFLICT (link_id) DO UPDATE SET json = excluded.json',
      linkId,
      JSON.stringify(cs),
    );
    this.casterCache.set(linkId, cs);
  }

  // -------------------------------------------------------------------------
  // Admin RPC (called by the worker after registry checks)

  async init(req: InitRequest): Promise<{ linkId: string; token: string | null }> {
    if (this.meta('eventId')) throw new Error('already_initialized');
    const { link, token } = await this.makeOrganizer(req.owner);
    this.ctx.storage.transactionSync(() => {
      this.storeLink(link);
      this.writeMeta(req.eventId, req.expiresAt ?? null, !!req.owner);
    });
    const payload: { name: I18nText; mode: Mode; sandbox?: boolean } = { name: req.name, mode: req.mode };
    if (req.sandbox) payload.sandbox = true;
    this.commit([{ type: 'config.set', payload }], link.id);
    return { linkId: link.id, token };
  }

  /** Source data for a rehearsal copy. Organizer only. */
  async copySource(caller: Caller): Promise<RpcResult<CopySource>> {
    return this.rpc(async () => {
      this.assertLive();
      requireRole(await this.linkOf(caller), 'organizer');
      return {
        state: this.projector().state,
        links: this.roleLinks().map(linkInfo),
        privateEvent: this.privateInfo().event,
        privateTeams: this.privateInfo().teams,
      };
    });
  }

  /**
   * Initialise an empty room from a list of events (no size limit, validated like a normal batch
   * by the organizer), plus extra links with fresh tokens.
   */
  async initSeeded(req: SeedRequest): Promise<RpcResult<SeedResult>> {
    return this.rpc(async () => {
      if (this.purged || this.meta('eventId')) fail(409, 'already_initialized');
      const events: EventInput[] = [];
      for (let i = 0; i < req.events.length; i++) {
        const p = EventInputSchema.safeParse(req.events[i]);
        if (!p.success) fail(422, 'invalid_event', { index: i, message: p.error!.issues[0]?.message });
        events.push(p.data!);
      }
      const org = await this.makeOrganizer(req.owner);
      if (events.length) this.validateBatch(org.link, events);
      const extra = await Promise.all(req.links.map((l) => this.makeLink(l.role, l.label, l.delayMs)));
      this.ctx.storage.transactionSync(() => {
        for (const l of [org, ...extra]) this.storeLink(l.link);
        for (const { link } of extra) {
          if (link.role === 'caster') this.saveCasterState(link.id, defaultCasterState(link.delayMs));
        }
        const pe = PrivateEventInfoSchema.safeParse(req.privateEvent ?? {});
        if (pe.success) this.putPrivate(PRIVATE_EVENT_KEY, pe.data);
        this.writeMeta(req.eventId, req.expiresAt ?? null, !!req.owner);
      });
      if (events.length) this.commit(events, org.link.id);
      // Team mentions, for teams the seed created (the webhook URL is never copied).
      const teams = this.projector().state.teams;
      for (const [teamId, info] of Object.entries(req.privateTeams ?? {})) {
        const p = PrivateTeamInfoSchema.safeParse(info);
        if (teams[teamId] && p.success) this.putPrivate(PRIVATE_TEAM_PREFIX + teamId, p.data);
      }
      return {
        ...(org.token ? { organizer: { linkId: org.link.id, token: org.token } } : {}),
        links: extra.map(({ link, token }) => ({ link: linkInfo(link), token })),
      };
    });
  }

  /**
   * Initialise an empty room from an export file (an `ImportRequest` JSON body, streamed so it may
   * exceed the RPC message limit). The log is replayed and validated, then stored unchanged.
   */
  async importEvent(
    eventId: string,
    body: ReadableStream<Uint8Array>,
    maxBytes: number,
    /** Worker clock at the request, for the sandbox expiry. */
    nowMs: number,
    owner: RoomUser,
  ): Promise<RpcResult<ImportResult>> {
    return this.rpc(async () => {
      if (this.purged || this.meta('eventId')) fail(409, 'already_initialized');
      const text = await readStreamText(body, maxBytes);
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        fail(400, 'invalid_json');
      }
      const p = ImportRequestSchema.safeParse(raw);
      if (!p.success) {
        const issue = p.error.issues[0];
        fail(400, 'invalid_file', { message: issue ? `${issue.path.join('.')}: ${issue.message}` : 'invalid file' });
      }
      const { file, sandbox = false, ttlHours = REHEARSAL_DEFAULT_TTL_HOURS } = p.data!;
      const expiresAt = sandbox ? nowMs + ttlHours * HOUR_MS : null;
      const entries = file.entries as LogEntry[];
      if (!entries.length) fail(422, 'empty_log');
      const structural = findExportLogError(entries);
      if (structural) fail(422, structural.error, { index: structural.index });

      // Replay: every entry must have been valid against the state before it.
      const proj = new Projector();
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i]!;
        if (e.type === 'revoke') {
          if (!proj.bySeq(e.payload.seq)) fail(422, 'unknown_entry', { index: i });
        } else {
          const err = validateAgainstState(proj, e);
          // Logs from before these checks may declare a set winner over stats that don't add up or against the winner rule,
          // or move a group with matchups to another stage.
          if (err && !['inconsistent_stats', 'winner_rule_mismatch', 'group_has_matchups'].includes(err)) fail(422, err, { index: i });
        }
        proj.append([e]);
      }

      // Exported links come back revoked (no usable token); the organizer may reissue them.
      const ids = new Set<string>();
      const imported: Link[] = [];
      for (const l of file.links) {
        if (!idSchema.safeParse(l.id).success) fail(422, 'invalid_link');
        if (ids.has(l.id)) fail(422, 'duplicate_link');
        ids.add(l.id);
        imported.push({
          id: l.id,
          role: l.role,
          label: l.label,
          delayMs: Math.min(l.delayMs, MAX_DELAY_MS),
          revoked: true,
          createdAt: l.createdAt,
          tokenHash: `imported:${randomHex(16)}`,
          imported: true,
          userId: null,
          syncedAt: 0,
          overlayHash: null,
        });
      }
      let org = await this.makeOrganizer(owner);
      while (ids.has(org.link.id)) org = await this.makeOrganizer(owner);

      // Private notes: keep matchup notes only for matchups that exist after replay.
      const priv = file.private;
      const privRows: [string, object][] = [];
      if (priv) {
        privRows.push([PRIVATE_EVENT_KEY, priv.event]);
        for (const [m, info] of Object.entries(priv.matchups)) {
          if (proj.state.matchups[m]) privRows.push([PRIVATE_MATCHUP_PREFIX + m, info]);
        }
        for (const [teamId, info] of Object.entries(priv.teams ?? {})) {
          if (proj.state.teams[teamId]) privRows.push([PRIVATE_TEAM_PREFIX + teamId, info]);
        }
      }

      this.ctx.storage.transactionSync(() => {
        for (const l of [...imported, org.link]) this.storeLink(l);
        for (const [k, v] of privRows) this.putPrivate(k, v);
        this.writeMeta(eventId, expiresAt, true);
        for (const e of entries) {
          this.sql.exec(
            'INSERT INTO log (seq, ts, actor, type, payload) VALUES (?, ?, ?, ?, ?)',
            e.seq,
            e.ts,
            e.actor,
            e.type,
            JSON.stringify(e.payload),
          );
        }
      });
      this.proj = proj;
      // Keep the config flag in line with the registry (the web shows a REHEARSAL banner from it).
      if (proj.state.config.sandbox !== sandbox) {
        this.commit([{ type: 'config.set', payload: { sandbox } }], org.link.id);
      }
      return {
        name: file.event.name,
        mode: file.event.mode,
        sandbox,
        expiresAt,
      };
    });
  }

  /**
   * Organizer delete, step 1: check the organizer and the typed name. The worker then marks
   * the registry and calls `markDeleted` on this room and its rehearsal copies.
   */
  async authorizeDelete(caller: Caller, name: string): Promise<RpcResult<{ ok: true }>> {
    return this.rpc(async () => {
      this.assertLive();
      requireRole(await this.linkOf(caller), 'organizer');
      const n = this.projector().state.config.name;
      const typed = name.trim();
      const names = [n.primary, n.en, n.ja].filter((x): x is string => !!x?.trim()).map((x) => x.trim());
      if (!typed || !names.includes(typed)) fail(400, 'name_mismatch');
      return { ok: true as const };
    });
  }

  /**
   * Soft delete: from now on every request answers 410 `deleted` and open sockets are closed.
   * Storage stays until `purge()`, so `restore()` can undo it. Idempotent (keeps the first time).
   */
  async markDeleted(at: number): Promise<void> {
    if (this.purged || !this.meta('eventId')) return;
    if (this.meta('deletedAt') === null) {
      this.sql.exec('INSERT INTO meta (key, value) VALUES (?, ?)', 'deletedAt', String(at));
    }
    for (const ws of this.ctx.getWebSockets()) {
      send(ws, { type: 'error', error: 'deleted' });
      try {
        ws.close(WS_CLOSE.deleted, 'deleted');
      } catch {
        // already closed
      }
    }
    await this.ctx.storage.deleteAlarm();
  }

  /** Undo `markDeleted`. False if the room was already wiped (or never existed). */
  async restore(): Promise<boolean> {
    if (this.purged || !this.meta('eventId')) return false;
    this.sql.exec('DELETE FROM meta WHERE key = ?', 'deletedAt');
    return true;
  }

  /** Is the caller an organizer of this event? (Proof of ownership before moving it into an organization.) */
  async checkOrganizer(caller: Caller): Promise<RpcResult<{ ok: true }>> {
    return this.rpc(async () => {
      this.assertLive();
      requireRole(await this.linkOf(caller), 'organizer');
      return { ok: true as const };
    });
  }

  /**
   * The event now belongs to an organization, whose organizers log in: its organizer links stop
   * working for good. All other links stay. Idempotent; works on deleted rooms (they may be restored).
   */
  async adoptOrg(): Promise<void> {
    if (this.purged || !this.meta('eventId')) return;
    this.sql.exec("INSERT INTO meta (key, value) VALUES ('org', '1') ON CONFLICT (key) DO NOTHING");
    for (const l of this.roleLinks()) if (l.role === 'organizer') this.disableLink(l);
  }

  /**
   * A user's role in this event changed (null: no access any more). Their sockets reconnect to pick
   * it up, claims they may no longer hold are dropped, and an overlay token they made stops working.
   */
  async syncUser(userId: string, role: UserEventRole | null, at: number): Promise<void> {
    if (this.purged || !this.meta('eventId')) return;
    const link = this.userRow(userId);
    // Never opened this event: nothing to update.
    if (!link || at < link.syncedAt) return;
    link.syncedAt = at;
    this.sql.exec('UPDATE links SET synced_at = ? WHERE id = ?', at, link.id);
    this.setUserAccess(link, role);
  }

  /** Admin: the latest log entries with what is needed to describe them. Works on deleted rooms too. */
  async activity(limit: number): Promise<RpcResult<AdminActivityResponse>> {
    return this.rpc(async () => {
      if (this.purged || !this.meta('eventId')) fail(404, 'unknown_event');
      const p = this.projector();
      const entries = p.entries.slice(-limit).reverse();
      const have = new Set(entries.map((e) => e.seq));
      const related: LogEntry[] = [];
      for (const e of entries) {
        if (e.type !== 'revoke' || have.has(e.payload.seq)) continue;
        const target = p.bySeq(e.payload.seq);
        if (target) {
          have.add(target.seq);
          related.push(target);
        }
      }
      const actors = [...this.links().values()].map((l) => ({ linkId: l.id, role: l.role, label: l.label }));
      return { entries, related, total: p.entries.length, actors, state: p.state };
    });
  }

  /** Expired sandbox or deleted event: close every socket and wipe all storage (log, links, alarm). */
  async purge(): Promise<void> {
    if (this.purged) return;
    this.purged = true;
    for (const ws of this.ctx.getWebSockets()) {
      send(ws, { type: 'error', error: 'expired' });
      try {
        ws.close(4010, 'expired');
      } catch {
        // already closed
      }
    }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.proj = null;
    this.linkCache = null;
    this.claimCache = null;
    this.casterCache.clear();
    this.privateCache = null;
    this.snapshots.clear();
    this.revIdx = null;
    this.appendBuckets.clear();
  }

  private async rpc<T>(fn: () => Promise<T>): Promise<RpcResult<T>> {
    try {
      return { ok: true, value: await fn() };
    } catch (e) {
      if (e instanceof HttpError) return { ok: false, status: e.status, body: e.body };
      throw e;
    }
  }

  private assertLive(): void {
    if (this.purged) fail(410, 'expired');
    if (!this.meta('eventId')) fail(404, 'unknown_event');
    if (this.isDeleted()) fail(410, 'deleted');
  }

  private isDeleted(): boolean {
    return this.meta('deletedAt') !== null;
  }

  /** Marks the room initialised. Call inside a transaction with the rest of the initial data. */
  private writeMeta(eventId: string, expiresAt: number | null, inOrg: boolean): void {
    if (inOrg) this.sql.exec("INSERT INTO meta (key, value) VALUES ('org', '1')");
    this.sql.exec('INSERT INTO meta (key, value) VALUES (?, ?)', 'eventId', eventId);
    this.sql.exec('INSERT INTO meta (key, value) VALUES (?, ?)', 'createdAt', String(this.now()));
    // Rooms initialised before this key existed report null.
    this.sql.exec('INSERT INTO meta (key, value) VALUES (?, ?)', 'expiresAt', JSON.stringify(expiresAt));
  }

  private expiresAt(): number | null {
    const v = this.meta('expiresAt');
    return v ? (JSON.parse(v) as number | null) : null;
  }

  // -------------------------------------------------------------------------
  // HTTP

  override async fetch(request: Request): Promise<Response> {
    try {
      return await this.route(request);
    } catch (e) {
      if (e instanceof HttpError) return json(e.body, e.status, e.headers);
      console.error('EventRoom error', e);
      return json({ error: 'internal_error' } satisfies ApiError, 500);
    }
  }

  private async route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method;
    this.assertLive();
    const eventId = this.meta('eventId');

    if (path === '/ws') return this.acceptSocket(req);

    const link = await this.authenticate(req);
    const parts = path.split('/').filter(Boolean);

    switch (`${method} ${parts[0] ?? ''}`) {
      case 'GET me':
        if (parts.length === 1) return json(this.me(link, eventId!));
        break;
      case 'GET log':
        if (parts.length === 1) {
          const view = this.viewFor(link, this.requestedApiDelay(link, url));
          const after = url.searchParams.has('after') ? Number(url.searchParams.get('after')) : 0;
          return json(this.logResponse(view, after));
        }
        break;
      case 'GET snapshot':
        if (parts.length === 1) return json(this.snapshot(this.viewFor(link, this.requestedApiDelay(link, url))));
        break;
      case 'GET overlay':
        if (parts.length === 1) {
          const sel = OverlaySelectionSchema.safeParse(Object.fromEntries(url.searchParams));
          if (!sel.success) fail(400, 'invalid_request', { message: issueMessage(sel.error!) });
          return json(this.overlay(link, this.viewFor(link, this.requestedApiDelay(link, url)), sel.data!));
        }
        break;
      case 'POST events':
        if (parts.length === 1) {
          if (!isStaff(link.role)) fail(403, 'forbidden');
          this.checkAppendRate(link);
          return json(this.append(link, await readJson(req, BODY_LIMITS.events)));
        }
        break;
      case 'GET actors':
        if (parts.length === 1) {
          requireStaff(link);
          const actors = [...this.links().values()].map((l) => ({ linkId: l.id, role: l.role, label: l.label }));
          return json({ actors } satisfies ActorsResponse);
        }
        break;
      case 'GET export':
        if (parts.length === 1) {
          requireRole(link, 'organizer');
          return this.exportResponse(eventId!);
        }
        break;
      case 'GET claims':
        if (parts.length === 1) {
          requireStaff(link);
          return json({ claims: this.claimInfos() });
        }
        break;
      case 'POST claims':
        if (parts.length === 1) return json(this.claim(link, await readJson(req, BODY_LIMITS.small)));
        break;
      case 'DELETE claims':
        if (parts.length === 2) return json(this.release(link, decodePart(parts[1]!)));
        break;
      case 'GET links':
        if (parts.length === 1) {
          requireRole(link, 'organizer');
          return json({ links: this.roleLinks().map(linkInfo) });
        }
        break;
      case 'POST links':
        requireRole(link, 'organizer');
        if (parts.length === 1) return json(await this.createLink(await readJson(req, BODY_LIMITS.small)));
        if (parts.length === 3 && parts[2] === 'revoke') return json(this.revokeLink(link, parts[1]!));
        if (parts.length === 3 && parts[2] === 'reissue') return json(await this.reissueLink(parts[1]!));
        break;
      case 'GET caster':
        requireRole(link, 'caster');
        if (parts.length === 1) return json(this.casterResponse(link.id));
        break;
      case 'PATCH caster':
        requireRole(link, 'caster');
        if (parts.length === 1) return json(this.patchCaster(link, await readJson(req, BODY_LIMITS.small)));
        break;
      case 'POST caster':
        requireRole(link, 'caster');
        if (parts.length === 2 && parts[1] === 'step') return json(this.stepCaster(link, await readJson(req, BODY_LIMITS.small)));
        if (parts.length === 2 && parts[1] === 'overlay-token') return json(await this.newOverlayToken(link));
        break;
      case 'GET private':
        if (parts.length === 1) {
          requireStaff(link);
          return json(this.privateInfo());
        }
        break;
      case 'PUT private':
        if (parts.length === 2 && parts[1] === 'event') {
          requireOrganizerOrOperator(link);
          return json(this.putPrivateEvent(await readJson(req, BODY_LIMITS.privateEvent)));
        }
        if (parts.length === 3 && parts[1] === 'matchups') {
          requireStaff(link);
          return json(
            this.putPrivateMatchup(link, decodePart(parts[2]!), await readJson(req, BODY_LIMITS.privateMatchup)),
          );
        }
        if (parts.length === 3 && parts[1] === 'teams') {
          requireOrganizerOrOperator(link);
          return json(this.putPrivateTeam(decodePart(parts[2]!), await readJson(req, BODY_LIMITS.privateTeam)));
        }
        break;
      case 'GET discord':
        if (parts.length === 1) {
          requireStaff(link);
          return json(this.discordStatus());
        }
        break;
      case 'PUT discord':
        if (parts.length === 2 && parts[1] === 'webhook') {
          requireOrganizerOrOperator(link);
          return json(await this.putDiscordWebhook(await readJson(req, BODY_LIMITS.small)));
        }
        break;
      case 'POST discord':
        if (parts.length === 2 && parts[1] === 'send') {
          requireStaff(link);
          return json(await this.discordSend(link, await readJson(req, BODY_LIMITS.discordSend)));
        }
        break;
    }
    return fail(404, 'not_found');
  }

  /** `readOnly`: an overlay token. It sits in OBS for the whole event: it can show the stream, not steer it. */
  private async linkByToken(token: string | null): Promise<{ link: Link; readOnly: boolean } | null> {
    if (!token || !TOKEN_RE.test(token)) return null;
    const hash = await sha256Hex(token);
    for (const link of this.links().values()) {
      if (link.tokenHash !== hash && link.overlayHash !== hash) continue;
      return link.revoked ? null : { link, readOnly: link.userId !== null || link.overlayHash === hash };
    }
    return null;
  }

  private async linkOf(caller: Caller): Promise<Link> {
    if ('user' in caller) return this.userLink(caller.user);
    const found = (await this.linkByToken(caller.token)) ?? fail(401, 'unauthorized');
    if (found.readOnly) fail(403, 'forbidden');
    return found.link;
  }

  private async authenticate(req: Request): Promise<Link> {
    const user = userOf(req);
    if (user) return this.userLink(user);
    const { link, readOnly } = (await this.linkByToken(linkToken(req))) ?? fail(401, 'unauthorized');
    if (readOnly && req.method !== 'GET') fail(403, 'forbidden');
    return link;
  }

  private me(link: Link, eventId: string): MeResponse {
    const me: MeResponse = { eventId, linkId: link.id, role: link.role, label: link.label, expiresAt: this.expiresAt() };
    if (link.userId) me.user = true;
    return me;
  }

  /** 429 when a link appends faster than its token bucket allows. */
  private checkAppendRate(link: Link): void {
    const wait = this.appendBuckets.take(link.id, this.now());
    if (wait > 0) throw new HttpError(429, { error: 'rate_limited' }, { 'Retry-After': String(wait) });
  }

  // -------------------------------------------------------------------------
  // Readers

  /** Delay for an api reader: the link minimum, or longer if requested. */
  private requestedApiDelay(link: Link, url: URL): number {
    if (link.role !== 'api') return 0;
    const raw = url.searchParams.get('delay');
    let req = 0;
    if (raw !== null && raw !== '') {
      req = Number(raw);
      if (!Number.isInteger(req) || req < 0) fail(400, 'invalid_delay');
    }
    return Math.min(MAX_DELAY_MS, Math.max(link.delayMs, req));
  }

  /** What a reader may see now. `apiDelay` applies to the api role only. */
  private viewFor(reader: { id: string; role: Role }, apiDelay: number): View {
    const entries = this.entries;
    const head = this.head;
    if (isStaff(reader.role)) return { cursor: head };
    const now = this.now();
    if (reader.role === 'caster') {
      const cs = this.casterState(reader.id);
      const ci = effectiveCursor(cs, entries, now);
      const cursor = Math.min(ci.cursor, head);
      return { cursor, horizon: ci.horizon, ahead: cursor > ci.horizon, delayMs: cs.delayMs };
    }
    const horizon = horizonSeq(entries, now, apiDelay);
    return { cursor: horizon, horizon, ahead: false, delayMs: apiDelay };
  }

  /** Entries with after < seq ≤ cursor (seqs are contiguous from 1). */
  private slice(after: number, cursor: number): LogEntry[] {
    return this.entries.slice(Math.max(0, after), Math.max(0, cursor)) as LogEntry[];
  }

  private revIdx: ReturnType<typeof revokeIndex> | null = null;

  /** Entries for a reader: delayed readers get `undoneBy` hints so quickly-undone mistakes never show. */
  private viewSlice(view: View, after: number, cursor: number): LogEntry[] {
    const slice = this.slice(after, cursor);
    if (!view.delayMs) return slice;
    this.revIdx ??= revokeIndex(this.entries);
    return annotateUndone(slice, view.delayMs, this.revIdx);
  }

  private logResponse(view: View, after: number): LogResponse {
    const valid = Number.isInteger(after) && after >= 0 && after <= view.cursor;
    const res: LogResponse = {
      reset: !valid,
      entries: valid ? this.viewSlice(view, after, view.cursor) : this.viewSlice(view, 0, view.cursor),
      cursor: view.cursor,
    };
    if (view.horizon !== undefined) {
      res.horizon = view.horizon;
      res.ahead = !!view.ahead;
    }
    res.serverNow = this.now();
    return res;
  }

  private snapshot(view: View): SnapshotResponse {
    let state: TournamentState;
    if (view.cursor === this.head) state = this.projector().state;
    else {
      const key = `${view.delayMs ?? 0}:${view.cursor}`;
      const cached = this.snapshots.get(key);
      if (cached) state = cached;
      else {
        state = reduce(this.viewSlice(view, 0, view.cursor));
        if (this.snapshots.size >= SNAPSHOT_CACHE) this.snapshots.delete(this.snapshots.keys().next().value!);
        this.snapshots.set(key, state);
      }
    }
    const res: SnapshotResponse = { state, cursor: view.cursor };
    if (view.horizon !== undefined) res.ahead = !!view.ahead;
    return res;
  }

  /** Ready-to-show data for custom overlays: the reader's view, following the caster's choices for a caster. */
  private overlay(reader: { id: string; role: Role }, view: View, sel: OverlaySelection): OverlayData {
    const { state, cursor } = this.snapshot(view);
    const caster = reader.role === 'caster' ? this.casterState(reader.id) : null;
    return overlayData(state, { cursor, delayMs: view.delayMs ?? 0, now: this.now(), caster }, sel);
  }

  // -------------------------------------------------------------------------
  // Append

  private append(link: Link, body: unknown): { entries: LogEntry[] } {
    const parsed = EventBatchSchema.safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const index = issue && issue.path[0] === 'events' && typeof issue.path[1] === 'number' ? issue.path[1] : undefined;
      fail(400, 'invalid_event', {
        ...(index !== undefined ? { index } : {}),
        message: issue ? `${issue.path.join('.')}: ${issue.message}` : 'invalid batch',
      });
    }
    const events = parsed.data!.events;
    this.validateBatch(link, events);
    const entries = this.commit(events, link.id);
    this.pushAll();
    return { entries };
  }

  /** Authorize and validate every event of a batch in order (all-or-nothing). Synchronous. */
  private validateBatch(link: Link, events: EventInput[]): void {
    const main = this.projector();
    const claims = new Map([...this.claims()].map(([m, c]) => [m, c.linkId]));
    let scratch: Projector | null = null;
    let seq = main.cursor;
    const ts = Math.max(this.now(), main.entries[main.entries.length - 1]?.ts ?? 0);
    for (let i = 0; i < events.length; i++) {
      const ev = events[i]!;
      const proj: Projector = scratch ?? main;
      const authErr = authorize(ev, { role: link.role, linkId: link.id, claims, lookup: (s) => proj.bySeq(s) });
      if (authErr) fail(403, authErr, { index: i });
      const err = validateAgainstState(proj, ev);
      if (err) fail(422, err, { index: i });
      if (i < events.length - 1) {
        scratch ??= new Projector(main.entries);
        scratch.append([{ seq: ++seq, ts, actor: link.id, ...ev } as LogEntry]);
      }
    }
  }

  /** Persist events (one transaction) and apply them to the projector. */
  private commit(events: EventInput[], actor: string): LogEntry[] {
    const proj = this.projector();
    const last = proj.entries[proj.entries.length - 1];
    const ts = Math.max(this.now(), last?.ts ?? 0);
    let seq = last?.seq ?? 0;
    const entries = events.map((ev) => ({ seq: ++seq, ts, actor, type: ev.type, payload: ev.payload }) as LogEntry);
    this.ctx.storage.transactionSync(() => {
      for (const e of entries) {
        this.sql.exec(
          'INSERT INTO log (seq, ts, actor, type, payload) VALUES (?, ?, ?, ?, ?)',
          e.seq,
          e.ts,
          e.actor,
          e.type,
          JSON.stringify(e.payload),
        );
      }
    });
    proj.append(entries);
    if (entries.some((e) => e.type === 'revoke')) {
      // Undo hints of not-yet-released entries may change.
      this.revIdx = null;
      this.snapshots.clear();
    }
    return entries;
  }

  // -------------------------------------------------------------------------
  // Claims

  private claimInfos(): ClaimInfo[] {
    const links = this.links();
    return [...this.claims()]
      .map(([matchupId, c]) => ({ matchupId, linkId: c.linkId, label: links.get(c.linkId)?.label ?? '', since: c.since }))
      .sort((a, b) => a.since - b.since || a.matchupId.localeCompare(b.matchupId));
  }

  private claim(link: Link, body: unknown): { claims: ClaimInfo[] } {
    requireStaff(link);
    const p = ClaimRequestSchema.safeParse(body);
    if (!p.success) fail(400, 'invalid_request', { message: p.error!.issues[0]?.message });
    const { matchupId, force } = p.data!;
    if (!this.projector().state.matchups[matchupId]) fail(422, 'unknown_matchup');
    const claims = this.claims();
    const cur = claims.get(matchupId);
    if (cur?.linkId === link.id) return { claims: this.claimInfos() };
    if (cur && !(force && (link.role === 'organizer' || link.role === 'operator'))) fail(409, 'claimed');
    const since = this.now();
    this.sql.exec(
      'INSERT INTO claims (matchup_id, link_id, since) VALUES (?, ?, ?) ON CONFLICT (matchup_id) DO UPDATE SET link_id = excluded.link_id, since = excluded.since',
      matchupId,
      link.id,
      since,
    );
    claims.set(matchupId, { linkId: link.id, since });
    this.broadcastClaims();
    return { claims: this.claimInfos() };
  }

  private release(link: Link, matchupId: string): { claims: ClaimInfo[] } {
    requireStaff(link);
    const claims = this.claims();
    const cur = claims.get(matchupId);
    if (cur) {
      if (cur.linkId !== link.id && link.role !== 'organizer' && link.role !== 'operator') fail(403, 'forbidden');
      this.sql.exec('DELETE FROM claims WHERE matchup_id = ?', matchupId);
      claims.delete(matchupId);
      this.broadcastClaims();
    }
    return { claims: this.claimInfos() };
  }

  private broadcastClaims(): void {
    const msg: WsServerMessage = { type: 'claims', claims: this.claimInfos() };
    for (const { ws, att } of this.sockets()) if (att.authed && isStaff(att.role)) send(ws, msg);
  }

  // -------------------------------------------------------------------------
  // Private staff notes

  private putPrivateEvent(body: unknown): PrivateInfo {
    const p = PrivateEventInfoSchema.strict().safeParse(body);
    if (!p.success) fail(400, 'invalid_request', { message: issueMessage(p.error!) });
    this.putPrivate(PRIVATE_EVENT_KEY, p.data!);
    return this.broadcastPrivate();
  }

  private putPrivateMatchup(link: Link, matchupId: string, body: unknown): PrivateInfo {
    if (!idSchema.safeParse(matchupId).success || !this.projector().state.matchups[matchupId]) {
      fail(422, 'unknown_matchup');
    }
    if (link.role === 'inputter') {
      if (this.claims().get(matchupId)?.linkId !== link.id) fail(403, 'claim_required');
    } else requireOrganizerOrOperator(link);
    const p = PrivateMatchupInfoSchema.strict().safeParse(body);
    if (!p.success) fail(400, 'invalid_request', { message: issueMessage(p.error!) });
    this.putPrivate(PRIVATE_MATCHUP_PREFIX + matchupId, p.data!);
    return this.broadcastPrivate();
  }

  private putPrivateTeam(teamId: string, body: unknown): PrivateInfo {
    if (!idSchema.safeParse(teamId).success || !this.projector().state.teams[teamId]) fail(422, 'unknown_team');
    const p = PrivateTeamInfoSchema.safeParse(body);
    if (!p.success) fail(400, 'invalid_request', { message: issueMessage(p.error!) });
    this.putPrivate(PRIVATE_TEAM_PREFIX + teamId, p.data!.mentions.length ? p.data! : {});
    return this.broadcastPrivate();
  }

  /** Push the private notes to every staff socket (never caster/api). Returns them. */
  private broadcastPrivate(): PrivateInfo {
    const info = this.privateInfo();
    const msg: WsServerMessage = { type: 'private', ...info };
    for (const { ws, att } of this.sockets()) if (att.authed && isStaff(att.role)) send(ws, msg);
    return info;
  }

  // -------------------------------------------------------------------------
  // Discord (participant matchup calls through a channel webhook)

  private webhook(): StoredWebhook | null {
    const row = this.sql.exec<{ json: string }>('SELECT json FROM private_kv WHERE key = ?', DISCORD_WEBHOOK_KEY).toArray()[0];
    return row ? (JSON.parse(row.json) as StoredWebhook) : null;
  }

  private discordStatus(): DiscordStatus {
    const hook = this.webhook();
    const sends = this.sql
      .exec<{ id: string; ts: number; actor: string; matchup_id: string; call_key: string; label: string; message_id: string | null; rehearsal: number }>(
        'SELECT * FROM discord_sends ORDER BY ts DESC, rowid DESC',
      )
      .toArray()
      .map(
        (r): DiscordSend => ({
          id: r.id,
          ts: r.ts,
          actor: r.actor,
          matchupId: r.matchup_id,
          callKey: r.call_key,
          label: r.label,
          ...(r.message_id ? { messageId: r.message_id } : {}),
          ...(r.rehearsal ? { rehearsal: true } : {}),
        }),
      );
    return {
      connected: !!hook,
      ...(hook?.name ? { webhookName: hook.name } : {}),
      ...(hook?.channelId ? { channelId: hook.channelId } : {}),
      sends,
    };
  }

  private broadcastDiscord(): DiscordStatus {
    const status = this.discordStatus();
    const msg: WsServerMessage = { type: 'discord', ...status };
    for (const { ws, att } of this.sockets()) if (att.authed && isStaff(att.role)) send(ws, msg);
    return status;
  }

  /** Request to Discord with a timeout; network failures become 502 discord_error. */
  private async callDiscord(url: string, init: RequestInit = {}): Promise<Response> {
    try {
      return await this.discordFetch(url, { ...init, signal: AbortSignal.timeout(DISCORD_TIMEOUT_MS) });
    } catch (e) {
      return fail(502, DISCORD_ERRORS.failed, { message: e instanceof Error ? e.message : 'network error' });
    }
  }

  /** Connect (checked with Discord first), replace or (url: null) disconnect the webhook. */
  private async putDiscordWebhook(body: unknown): Promise<DiscordStatus> {
    const p = DiscordWebhookRequestSchema.safeParse(body);
    if (!p.success) fail(400, DISCORD_ERRORS.invalidWebhook, { message: issueMessage(p.error!) });
    const url = p.data!.url;
    if (url === null) {
      this.sql.exec('DELETE FROM private_kv WHERE key = ?', DISCORD_WEBHOOK_KEY);
      return this.broadcastDiscord();
    }
    const res = await this.callDiscord(url);
    if (!res.ok) fail(422, DISCORD_ERRORS.invalidWebhook, { message: `Discord answered ${res.status}` });
    const info = (await res.json().catch(() => ({}))) as { name?: unknown; channel_id?: unknown };
    const stored: StoredWebhook = {
      url,
      ...(typeof info.name === 'string' ? { name: info.name.slice(0, 100) } : {}),
      ...(typeof info.channel_id === 'string' ? { channelId: info.channel_id.slice(0, 32) } : {}),
    };
    this.sql.exec(
      'INSERT INTO private_kv (key, json) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET json = excluded.json',
      DISCORD_WEBHOOK_KEY,
      JSON.stringify(stored),
    );
    return this.broadcastDiscord();
  }

  /**
   * Send one participant call: the mention line of both teams, then the text as staff send it.
   * Only the teams' mentions may ping (none from a rehearsal copy). A call that was already sent
   * needs `resend: true`.
   */
  private async discordSend(link: Link, body: unknown): Promise<DiscordSendResponse> {
    const p = DiscordSendRequestSchema.safeParse(body);
    if (!p.success) fail(400, 'invalid_request', { message: issueMessage(p.error!) });
    const req = p.data!;
    const state = this.projector().state;
    if (!state.matchups[req.matchupId]) fail(422, 'unknown_matchup');
    if (link.role === 'inputter') {
      if (this.claims().get(req.matchupId)?.linkId !== link.id) fail(403, 'claim_required');
    } else requireOrganizerOrOperator(link);
    const hook = this.webhook();
    if (!hook) fail(409, DISCORD_ERRORS.notConnected);

    const rehearsal = !!state.config.sandbox;
    const pings = discordPings(state, this.privateInfo(), req.matchupId);
    const content = discordMessage(pings, req.content, rehearsal);
    if (charCount(content) > DISCORD_MAX_CHARS) fail(422, DISCORD_ERRORS.tooLong, { message: `${charCount(content)} > ${DISCORD_MAX_CHARS}` });

    const key = `${req.matchupId} ${req.callKey}`;
    if (!req.resend) {
      const prev = this.sql
        .exec<{ ts: number }>(
          'SELECT ts FROM discord_sends WHERE matchup_id = ? AND call_key = ? ORDER BY ts DESC LIMIT 1',
          req.matchupId,
          req.callKey,
        )
        .toArray()[0];
      if (prev) fail(409, DISCORD_ERRORS.alreadySent);
    }
    if (this.discordInFlight.has(key)) fail(409, DISCORD_ERRORS.inProgress);
    const wait = this.discordBuckets.take(link.id, this.now());
    if (wait > 0) throw new HttpError(429, { error: 'rate_limited' }, { 'Retry-After': String(wait) });

    this.discordInFlight.add(key);
    try {
      const payload = JSON.stringify({
        content,
        allowed_mentions: rehearsal ? { parse: [] } : { parse: [], users: pings.users, roles: pings.roles },
      });
      const post = () =>
        this.callDiscord(`${hook!.url}?wait=true`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload });
      let res = await post();
      if (res.status === 429) {
        const ms = await retryAfterMs(res);
        if (ms > DISCORD_MAX_SERVER_WAIT_MS) {
          throw new HttpError(429, { error: DISCORD_ERRORS.rateLimited, message: String(ms) }, { 'Retry-After': String(Math.ceil(ms / 1000)) });
        }
        await this.discordSleep(ms);
        res = await post();
        if (res.status === 429) {
          const again = await retryAfterMs(res);
          throw new HttpError(429, { error: DISCORD_ERRORS.rateLimited, message: String(again) }, { 'Retry-After': String(Math.ceil(again / 1000)) });
        }
      }
      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        fail(502, DISCORD_ERRORS.failed, { message: `Discord answered ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}` });
      }
      const msg = (await res.json().catch(() => ({}))) as { id?: unknown };
      if (this.purged) fail(410, 'expired');
      const sent: DiscordSend = {
        id: randomHex(8),
        ts: this.now(),
        actor: link.id,
        matchupId: req.matchupId,
        callKey: req.callKey,
        label: req.label,
        ...(typeof msg.id === 'string' ? { messageId: msg.id.slice(0, 32) } : {}),
        ...(rehearsal ? { rehearsal: true } : {}),
      };
      this.sql.exec(
        'INSERT INTO discord_sends (id, ts, actor, matchup_id, call_key, label, message_id, rehearsal) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        sent.id,
        sent.ts,
        sent.actor,
        sent.matchupId,
        sent.callKey,
        sent.label,
        sent.messageId ?? null,
        rehearsal ? 1 : 0,
      );
      this.sql.exec(
        'DELETE FROM discord_sends WHERE id NOT IN (SELECT id FROM discord_sends ORDER BY ts DESC, rowid DESC LIMIT ?)',
        DISCORD_SENDS_KEPT,
      );
      return { send: sent, status: this.broadcastDiscord() };
    } finally {
      this.discordInFlight.delete(key);
    }
  }

  // -------------------------------------------------------------------------
  // Links

  /** Links with a URL (not the rows of logged-in users). */
  private roleLinks(): Link[] {
    return [...this.links().values()].filter((l) => !l.userId);
  }

  private userRow(userId: string): Link | undefined {
    for (const l of this.links().values()) if (l.userId === userId) return l;
    return undefined;
  }

  /** The row of a logged-in user, created on their first visit and kept in step with the worker's answer. */
  private userLink(u: RoomUser): Link {
    const link = this.userRow(u.userId);
    if (!link) {
      const made = this.makeUserRow(u);
      this.storeLink(made);
      return made;
    }
    // Resolved before the last role change reached this room: the client should simply try again.
    if (u.at < link.syncedAt) fail(409, 'access_changed');
    this.setUserAccess(link, u.role);
    if (link.label !== u.name) {
      link.label = u.name;
      this.sql.exec('UPDATE links SET label = ? WHERE id = ?', u.name, link.id);
    }
    return link;
  }

  private makeUserRow(u: RoomUser): Link {
    return {
      id: randomHex(6),
      role: u.role,
      tokenHash: noToken(u.userId),
      label: u.name,
      delayMs: DEFAULT_CASTER_DELAY_MS,
      revoked: false,
      createdAt: this.now(),
      imported: false,
      userId: u.userId,
      syncedAt: 0,
      overlayHash: null,
    };
  }

  /** Apply a user's role (null: no access). No-op when nothing changes. */
  private setUserAccess(link: Link, role: UserEventRole | null): void {
    const revoked = role === null;
    if (link.revoked === revoked && (revoked || link.role === role)) return;
    link.revoked = revoked;
    if (role) link.role = role;
    link.tokenHash = noToken(link.userId!);
    this.sql.exec('UPDATE links SET role = ?, revoked = ?, token_hash = ? WHERE id = ?', link.role, revoked ? 1 : 0, link.tokenHash, link.id);
    if (revoked || !isStaff(link.role)) this.dropClaimsOf(link.id);
    this.closeLinkSockets(link.id, 'revoked', 'token');
    this.closeLinkSockets(link.id, 'access_changed', 'session');
  }

  /** The first organizer of a new room: its logged-in creator, or an organizer link (not stored yet). */
  private async makeOrganizer(owner: RoomUser | undefined): Promise<{ link: Link; token: string | null }> {
    if (owner) return { link: this.makeUserRow({ ...owner, role: 'organizer' }), token: null };
    return this.makeLink('organizer', 'Organizer', 0);
  }

  /** Organizers of an organization's event log in; organizer links can't be made or revived there. */
  private assertLinkRole(role: Role): void {
    if (role === 'organizer' && this.meta('org') !== null) fail(403, 'organizer_login_only');
  }

  /**
   * A read-only token for a caster's overlays in OBS (which can't log in): it reads what this caster
   * may see and nothing else. A new one replaces the last. A role link keeps its own token.
   */
  private async newOverlayToken(link: Link): Promise<{ token: string }> {
    const token = randomHex(32);
    const before = link.tokenHash;
    const hash = await sha256Hex(token);
    // The role may have changed, or the link been reissued, while hashing.
    if (link.revoked || link.role !== 'caster' || link.tokenHash !== before) fail(403, 'forbidden');
    if (link.userId) {
      link.tokenHash = hash;
      this.sql.exec('UPDATE links SET token_hash = ? WHERE id = ?', hash, link.id);
    } else {
      link.overlayHash = hash;
      this.sql.exec('UPDATE links SET overlay_hash = ? WHERE id = ?', hash, link.id);
    }
    this.closeLinkSockets(link.id, 'reissued', 'readOnly');
    return { token };
  }

  /** A new link with a fresh token (not stored yet). */
  private async makeLink(role: Role, label: string, delayMs: number): Promise<{ link: Link; token: string }> {
    const token = randomHex(32);
    const link: Link = {
      id: randomHex(6),
      role,
      tokenHash: await sha256Hex(token),
      label,
      delayMs,
      revoked: false,
      createdAt: this.now(),
      imported: false,
      userId: null,
      syncedAt: 0,
      overlayHash: null,
    };
    return { link, token };
  }

  private storeLink(link: Link): void {
    this.sql.exec(
      'INSERT INTO links (id, role, token_hash, label, delay_ms, revoked, created_at, imported, user_id, synced_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      link.id,
      link.role,
      link.tokenHash,
      link.label,
      link.delayMs,
      link.revoked ? 1 : 0,
      link.createdAt,
      link.imported ? 1 : 0,
      link.userId,
      link.syncedAt,
    );
    this.links().set(link.id, link);
  }

  private async newLink(role: Role, label: string, delayMs: number): Promise<{ link: Link; token: string }> {
    const made = await this.makeLink(role, label, delayMs);
    this.storeLink(made.link);
    return made;
  }

  private async createLink(body: unknown): Promise<CreateLinkResponse> {
    const p = CreateLinkSchema.safeParse(body);
    if (!p.success) fail(400, 'invalid_request', { message: p.error!.issues[0]?.message });
    const { role, label, delayMs } = p.data!;
    this.assertLinkRole(role);
    const delayed = role === 'caster' || role === 'api';
    const { link, token } = await this.newLink(role, label, delayed ? (delayMs ?? DEFAULT_CASTER_DELAY_MS) : 0);
    if (role === 'caster') this.saveCasterState(link.id, defaultCasterState(link.delayMs));
    return { link: linkInfo(link), token };
  }

  private revokeLink(actor: Link, linkId: string): { link: LinkInfo } {
    const link = this.links().get(linkId);
    // A user's access is changed through their role, not here.
    if (!link || link.userId) return fail(404, 'unknown_link');
    if (link.id === actor.id) fail(409, 'cannot_revoke_self');
    this.disableLink(link);
    return { link: linkInfo(link) };
  }

  private disableLink(link: Link): void {
    if (link.revoked) return;
    link.revoked = true;
    this.sql.exec('UPDATE links SET revoked = 1 WHERE id = ?', link.id);
    this.dropClaimsOf(link.id);
    this.closeLinkSockets(link.id, 'revoked');
  }

  /** New token for the same link id. The old token and its overlay token stop working; a revoked link is re-enabled. */
  private async reissueLink(linkId: string): Promise<CreateLinkResponse> {
    const link = this.links().get(linkId);
    if (!link || link.userId) return fail(404, 'unknown_link');
    this.assertLinkRole(link.role);
    const token = randomHex(32);
    link.tokenHash = await sha256Hex(token);
    link.overlayHash = null;
    link.revoked = false;
    this.sql.exec('UPDATE links SET token_hash = ?, overlay_hash = NULL, revoked = 0 WHERE id = ?', link.tokenHash, linkId);
    this.closeLinkSockets(linkId, 'reissued');
    return { link: linkInfo(link), token };
  }

  private dropClaimsOf(linkId: string): void {
    const claims = this.claims();
    let changed = false;
    for (const [m, c] of claims) {
      if (c.linkId === linkId) {
        claims.delete(m);
        changed = true;
      }
    }
    if (changed) {
      this.sql.exec('DELETE FROM claims WHERE link_id = ?', linkId);
      this.broadcastClaims();
    }
  }

  /** `only`: just the sockets opened with a token, with a read-only token, or with a login. */
  private closeLinkSockets(linkId: string, reason: string, only?: 'token' | 'readOnly' | 'session'): void {
    for (const { ws, att } of this.sockets()) {
      if (att.authed && att.linkId === linkId && (!only || (only === 'readOnly' ? att.readOnly : (only === 'session') === !!att.session))) {
        send(ws, { type: 'error', error: reason });
        try {
          ws.close(reason === 'access_changed' ? WS_CLOSE.accessChanged : WS_CLOSE.unauthorized, reason);
        } catch {
          // already closed
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Export

  private exportResponse(eventId: string): Response {
    const { config } = this.projector().state;
    const file: ExportFile = {
      format: EXPORT_FORMAT,
      exportedAt: this.now(),
      event: { id: eventId, name: config.name, mode: config.mode, sandbox: !!config.sandbox },
      links: [...this.links().values()].map(linkInfo),
      entries: this.entries as LogEntry[],
      private: this.privateInfo(),
    };
    return new Response(JSON.stringify(file), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${eventId}.json"`,
      },
    });
  }

  // -------------------------------------------------------------------------
  // Caster

  private casterResponse(linkId: string): CasterResponse {
    const state = this.casterState(linkId);
    const view = this.viewFor({ id: linkId, role: 'caster' }, 0);
    return { state, serverNow: this.now(), cursor: view.cursor, horizon: view.horizon ?? 0, ahead: !!view.ahead };
  }

  /**
   * Confirmation is required when the change could reveal entries early:
   * lowering the delay, or moving the hold cursor forward beyond the delay horizon.
   * Checks use the requested (unclamped) cursor so the answer never depends on
   * unreleased entries.
   */
  private patchCaster(link: Link, body: unknown): CasterResponse {
    const p = CasterPatchSchema.safeParse(body);
    if (!p.success) fail(400, 'invalid_request', { message: p.error!.issues[0]?.message });
    const { patch, confirm } = p.data!;
    const now = this.now();
    const cur = this.casterState(link.id);
    const before = effectiveCursor(cur, this.entries, now);
    const next: CasterState = { ...cur };
    for (const [k, v] of Object.entries(patch)) if (v !== undefined) (next as unknown as Record<string, unknown>)[k] = v;
    if (patch.mode === 'hold' && cur.mode !== 'hold' && patch.holdCursor === undefined) {
      next.holdCursor = Math.min(before.cursor, this.head);
    }
    const nextHorizon = horizonSeq(this.entries, now, next.delayMs);
    const lowering = next.delayMs < cur.delayMs;
    const advancingPast =
      next.mode === 'hold' && next.holdCursor > nextHorizon && next.holdCursor > Math.min(before.cursor, this.head);
    if ((lowering || advancingPast) && !confirm) fail(409, 'confirm_required');
    next.holdCursor = Math.min(next.holdCursor, this.head);
    this.saveCasterState(link.id, next);
    // Undo hints depend on the delay: a delay change resends the reader's log from scratch.
    this.pushToLink(link.id, next.delayMs !== cur.delayMs);
    this.scheduleAlarm();
    return this.casterResponse(link.id);
  }

  private stepCaster(link: Link, body: unknown): CasterResponse {
    const p = CasterStepSchema.safeParse(body ?? {});
    if (!p.success) fail(400, 'invalid_request', { message: p.error!.issues[0]?.message });
    const count = p.data!.count ?? 1;
    const cur = this.casterState(link.id);
    const before = effectiveCursor(cur, this.entries, this.now());
    const base = Math.min(before.cursor, this.head);
    const target = count === 'all' ? Number.POSITIVE_INFINITY : base + count;
    if ((count === 'all' || target > before.horizon) && !p.data!.confirm) fail(409, 'confirm_required');
    this.saveCasterState(link.id, { ...cur, mode: 'hold', holdCursor: Math.min(target, this.head) });
    this.pushToLink(link.id);
    this.scheduleAlarm();
    return this.casterResponse(link.id);
  }

  // -------------------------------------------------------------------------
  // WebSockets (hibernation API)

  private acceptSocket(req: Request): Response {
    if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') fail(426, 'upgrade_required');
    const user = userOf(req);
    const userLinkId = user ? this.userLink(user).id : undefined;
    const pair = new WebSocketPair();
    const server = pair[1];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ authed: false, deadline: this.now() + WS_AUTH_TIMEOUT_MS, ...(userLinkId ? { userLinkId } : {}) } satisfies Attachment);
    this.scheduleAlarm();
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (this.purged) return;
    if (this.isDeleted()) {
      try {
        ws.close(WS_CLOSE.deleted, 'deleted');
      } catch {
        // already closed
      }
      return;
    }
    if (!this.wsFlood.hit(ws, this.now())) {
      send(ws, { type: 'error', error: 'rate_limited' });
      try {
        ws.close(WS_CLOSE_RATE_LIMITED, 'rate_limited');
      } catch {
        // already closed
      }
      return;
    }
    if (typeof message !== 'string' || message.length > 8192) {
      send(ws, { type: 'error', error: 'invalid_message' });
      return;
    }
    let msg: { type?: unknown; token?: unknown; after?: unknown; view?: unknown };
    try {
      msg = JSON.parse(message);
    } catch {
      send(ws, { type: 'error', error: 'invalid_message' });
      return;
    }
    if (msg?.type === 'ping') return send(ws, { type: 'pong' });
    if (msg?.type !== 'auth') return send(ws, { type: 'error', error: 'invalid_message' });

    const att = ws.deserializeAttachment() as Attachment | null;
    if (att?.authed) return send(ws, { type: 'error', error: 'already_authenticated' });
    const sel = msg.view === 'overlay' ? OverlaySelectionSchema.safeParse(msg) : null;
    if (sel && !sel.success) return send(ws, { type: 'error', error: 'invalid_message', message: issueMessage(sel.error) });
    // A socket opened with a login is that user; what the client says about tokens doesn't matter.
    const user = att?.userLinkId ? this.links().get(att.userLinkId) : undefined;
    const found = user ? null : await this.linkByToken(typeof msg.token === 'string' ? msg.token : null);
    const link = user ? (user.revoked ? null : user) : found?.link;
    const eventId = this.meta('eventId');
    if (!link || !eventId) {
      send(ws, { type: 'error', error: 'unauthorized' });
      try {
        ws.close(4001, 'unauthorized');
      } catch {
        // ignore
      }
      return;
    }
    const after = typeof msg.after === 'number' ? msg.after : 0;
    const authed: AuthedAttachment = {
      authed: true,
      linkId: link.id,
      role: link.role,
      sent: 0,
      hz: 0,
      delayMs: link.role === 'api' ? link.delayMs : 0,
      ...(user ? { session: true } : {}),
      ...(found?.readOnly ? { readOnly: true } : {}),
      ...(sel ? { overlay: sel.data } : {}),
    };
    send(ws, { type: 'welcome', me: this.me(link, eventId), serverNow: this.now() });
    const view = this.viewForAtt(authed);
    if (authed.overlay) this.sendOverlay(ws, authed, view);
    else sendLog(ws, this.logResponse(view, after));
    authed.sent = view.cursor;
    authed.hz = view.horizon ?? view.cursor;
    ws.serializeAttachment(authed);
    if (authed.overlay) return this.scheduleAlarm();
    if (isStaff(link.role)) {
      send(ws, { type: 'claims', claims: this.claimInfos() });
      send(ws, { type: 'private', ...this.privateInfo() });
      send(ws, { type: 'discord', ...this.discordStatus() });
    }
    if (link.role === 'caster') send(ws, { type: 'caster', ...this.casterResponse(link.id) });
    this.scheduleAlarm();
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, reason);
    } catch {
      // already closed
    }
    this.scheduleAlarm();
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, 'error');
    } catch {
      // ignore
    }
  }

  override async alarm(): Promise<void> {
    if (this.purged || this.isDeleted()) return;
    const now = this.now();
    for (const { ws, att } of this.sockets()) {
      if (!att.authed) {
        if (att.deadline <= now) {
          send(ws, { type: 'error', error: 'auth_timeout' });
          try {
            ws.close(4000, 'auth_timeout');
          } catch {
            // ignore
          }
        }
      } else if (!isStaff(att.role)) this.pushTo(ws, att);
    }
    this.scheduleAlarm();
  }

  private sockets(): { ws: WebSocket; att: Attachment }[] {
    const out: { ws: WebSocket; att: Attachment }[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      const att = ws.deserializeAttachment() as Attachment | null;
      if (att) out.push({ ws, att });
    }
    return out;
  }

  private viewForAtt(att: AuthedAttachment): View {
    return this.viewFor({ id: att.linkId, role: att.role }, att.delayMs);
  }

  /** Send whatever changed for this socket since the last push. */
  private pushTo(ws: WebSocket, att: AuthedAttachment): void {
    const view = this.viewForAtt(att);
    const hz = view.horizon ?? view.cursor;
    if (view.cursor === att.sent && hz === att.hz) return;
    if (!att.overlay) sendLog(ws, this.logResponse(view, att.sent));
    else if (view.cursor !== att.sent) this.sendOverlay(ws, att, view);
    att.sent = view.cursor;
    att.hz = hz;
    ws.serializeAttachment(att);
  }

  private sendOverlay(ws: WebSocket, att: AuthedAttachment, view: View): void {
    send(ws, { type: 'overlay', ...this.overlay({ id: att.linkId, role: att.role }, view, att.overlay ?? {}) });
  }

  /** After an append: push to every authenticated socket whose view changed, then reschedule. */
  private pushAll(): void {
    for (const { ws, att } of this.sockets()) if (att.authed) this.pushTo(ws, att);
    this.scheduleAlarm();
  }

  /** After a caster change: send the caster state and the matching log delta to all of the link's sockets. */
  private pushToLink(linkId: string, reset = false): void {
    const caster = this.casterResponse(linkId);
    for (const { ws, att } of this.sockets()) {
      if (!att.authed || att.linkId !== linkId) continue;
      if (!att.overlay) send(ws, { type: 'caster', ...caster });
      if (reset || att.overlay) att.sent = -1; // invalid `after` → reset log; overlays are always sent whole
      this.pushTo(ws, att);
    }
  }

  /** Alarm at the earliest moment a delayed socket's horizon moves or an auth deadline passes. */
  private scheduleAlarm(): void {
    if (this.purged) return;
    let next = Number.POSITIVE_INFINITY;
    const entries = this.entries;
    for (const { att } of this.sockets()) {
      if (!att.authed) next = Math.min(next, att.deadline);
      else if (!isStaff(att.role)) {
        const delay = att.role === 'caster' ? this.casterState(att.linkId).delayMs : att.delayMs;
        const t = nextReleaseAt(entries, att.hz, delay);
        if (t !== null) next = Math.min(next, t);
      }
    }
    // The alarm API uses the wall clock; translate from the (possibly offset) server clock.
    if (Number.isFinite(next)) void this.ctx.storage.setAlarm(next - this.clockOffsetMs);
    else void this.ctx.storage.deleteAlarm();
  }
}

// ---------------------------------------------------------------------------
// Helpers

function requireRole(link: Link, role: Role): void {
  if (link.role !== role) fail(403, 'forbidden');
}

function requireOrganizerOrOperator(link: Link): void {
  if (link.role !== 'organizer' && link.role !== 'operator') fail(403, 'forbidden');
}

function requireStaff(link: Link): void {
  if (!isStaff(link.role)) fail(403, 'forbidden');
}

function linkInfo(l: Link): LinkInfo {
  const info: LinkInfo = { id: l.id, role: l.role, label: l.label, delayMs: l.delayMs, revoked: l.revoked, createdAt: l.createdAt };
  if (l.imported) info.imported = true;
  return info;
}

/** The logged-in user the worker attached to a request, if any. */
function userOf(req: Request): RoomUser | null {
  const h = req.headers.get(USER_HEADER);
  return h ? (JSON.parse(decodeURIComponent(h)) as RoomUser) : null;
}

/** A URL path segment, decoded (404 `not_found` if malformed). */
function decodePart(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return fail(404, 'not_found');
  }
}

function issueMessage(err: z.ZodError): string {
  const issue = err.issues[0];
  return issue ? `${issue.path.join('.') || '(body)'}: ${issue.message}` : 'invalid request';
}

/** Parse a JSON body of at most `maxBytes` (413 `payload_too_large`, 400 `invalid_json`). */
/** Discord's wait for a 429, in ms (JSON `retry_after` in seconds, else the Retry-After header). */
async function retryAfterMs(res: Response): Promise<number> {
  const body = (await res.json().catch(() => ({}))) as { retry_after?: unknown };
  const sec = typeof body.retry_after === 'number' ? body.retry_after : Number(res.headers.get('Retry-After') ?? 1);
  return Math.max(0, Math.ceil((Number.isFinite(sec) ? sec : 1) * 1000));
}

async function readJson(req: Request, maxBytes: number): Promise<unknown> {
  const len = Number(req.headers.get('Content-Length') ?? 0);
  if (len > maxBytes) fail(413, 'payload_too_large');
  const text = req.body ? await readStreamText(req.body, maxBytes) : '';
  try {
    return JSON.parse(text);
  } catch {
    return fail(400, 'invalid_json');
  }
}

/** Read a byte stream as UTF-8 text, failing with 413 beyond `maxBytes`. */
async function readStreamText(body: ReadableStream<Uint8Array>, maxBytes: number): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      fail(413, 'payload_too_large');
    }
    out += decoder.decode(value, { stream: true });
  }
  return out + decoder.decode();
}

function send(ws: WebSocket, msg: WsServerMessage): void {
  try {
    ws.send(JSON.stringify(msg));
  } catch {
    // socket gone
  }
}

/** Send a log response, split into chunks of WS_CHUNK entries. */
function sendLog(ws: WebSocket, res: LogResponse): void {
  const { entries } = res;
  if (entries.length <= WS_CHUNK) return send(ws, { type: 'log', ...res });
  for (let i = 0; i < entries.length; i += WS_CHUNK) {
    const chunk = entries.slice(i, i + WS_CHUNK);
    const last = i + WS_CHUNK >= entries.length;
    send(ws, {
      type: 'log',
      ...res,
      reset: i === 0 ? res.reset : false,
      entries: chunk,
      cursor: last ? res.cursor : chunk[chunk.length - 1]!.seq,
    });
  }
}
