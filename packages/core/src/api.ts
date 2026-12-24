// HTTP + WebSocket contract between the worker and its clients (web app and external API consumers).
//
// Auth: /api/e/:eventId/* accepts either
//   - `Authorization: Bearer <link token>`: role links, overlays and API keys. Browsers keep tokens in
//     the URL fragment (#t=...) so they never reach server logs.
//   - the login session cookie (see accounts.ts), when there is no Authorization header.
// WebSocket clients authenticate with their first message: {type:'auth', token}, or {type:'auth'}
// on a socket opened with ?session=1 (login session). With view:'overlay' (and optional lang, matchup,
// focus) the socket gets {type:'overlay'} messages instead of the log.
//
// Admin (login session of an admin; see accounts.ts):
//   GET  /api/admin/events               → { events: RegistryEntry[] }   (deleted ones included)
//   DELETE /api/admin/events/:id         → DeleteEventResponse   soft delete (grace period)
//   POST /api/admin/events/:id/restore   → { restored: string[] }  undo a delete in the grace period
//   POST /api/admin/events/:id/purge     → { purged: string[] }    wipe a deleted event now
//   GET  /api/admin/events/:id/activity  → AdminActivityResponse   (?limit=1..50, default 10)
//   PUT  /api/admin/events/:id/org       ClaimEventRequest → { ok }  give an event without an organization to one
//   POST /api/admin/events/bulk          AdminBulkRequest → AdminBulkResponse
//        delete / restore / purge for up to ADMIN_BULK_MAX events; purge skips events that are not deleted.
//   GET  /api/admin/orgs                 → { orgs: AdminOrg[] }
//   POST /api/admin/orgs                 OrgNameRequest → AdminCreateOrgResponse
// Event:
//   GET    /api/e/:id/me                 → MeResponse
//   GET    /api/e/:id/log?after=N[&delay=ms]  → LogResponse   (delay param only for role 'api'; ≥ link minimum)
//   GET    /api/e/:id/snapshot[?delay=ms]     → SnapshotResponse
//   POST   /api/e/:id/events             { events: EventInput[] } → AppendResponse | ApiError
//   GET    /api/e/:id/claims             → ClaimsResponse                       (staff)
//   POST   /api/e/:id/claims             ClaimRequest → ClaimsResponse          (inputter/operator/organizer)
//   DELETE /api/e/:id/claims/:matchupId  → ClaimsResponse
//   GET    /api/e/:id/links              → { links: LinkInfo[] }                (organizer)
//   POST   /api/e/:id/links              CreateLinkRequest → CreateLinkResponse (organizer)
//   POST   /api/e/:id/links/:linkId/revoke   → { link: LinkInfo }           (organizer)
//   POST   /api/e/:id/links/:linkId/reissue  → CreateLinkResponse           (organizer)
//   GET    /api/e/:id/overlay[?lang&matchup&focus&delay]  → OverlayData     ready-to-show data for custom overlays
//   GET    /api/e/:id/caster             → CasterResponse                       (caster)
//   PATCH  /api/e/:id/caster             CasterPatchRequest → CasterResponse    (caster) 409 confirm_required
//   POST   /api/e/:id/caster/step        CasterStepRequest → CasterResponse     (caster) 409 confirm_required
//   POST   /api/e/:id/caster/overlay-token  → { token }                       (caster) read-only OBS token; replaces the last one
//   GET    /api/e/:id/ws                 WebSocket upgrade
//   GET    /api/e/:id/actors             → ActorsResponse                       (staff)  link id → label/role for history
//   GET    /api/e/:id/export             → ExportFile                           (organizer)
//   POST   /api/e/:id/rehearsal          RehearsalRequest → RehearsalResponse   (organizer)  sandbox copy of the structure
//   DELETE /api/e/:id                    DeleteEventRequest → DeleteEventResponse (organizer)  soft delete (grace period)
//   GET    /api/openapi.json             OpenAPI 3.1 description of the public API (no auth)
//   GET    /api/e/:id/private            → PrivateInfo                          (staff)
//   PUT    /api/e/:id/private/event      PrivateEventInfo → PrivateInfo         (organizer/operator)
//   PUT    /api/e/:id/private/matchups/:matchupId  PrivateMatchupInfo → PrivateInfo
//                                        (organizer/operator, or the inputter holding the claim)
//   PUT    /api/e/:id/private/teams/:teamId    PrivateTeamInfo → PrivateInfo  (organizer/operator)
//   Private notes are NOT part of the event log: never delayed, never visible to caster/api roles.
//   Changes are pushed to staff sockets as {type:'private'}. Rehearsal copies copy `event` and
//   `teams` (Discord mentions), never matchup notes.
//   GET    /api/e/:id/discord            → DiscordStatus                        (staff)
//   PUT    /api/e/:id/discord/webhook    DiscordWebhookRequest → DiscordStatus  (organizer/operator)
//   POST   /api/e/:id/discord/send       DiscordSendRequest → DiscordSendResponse
//                                        (organizer/operator, or the inputter holding the claim)
//   The webhook URL is write-only: it is never returned, exported or copied into a rehearsal.
//   Status changes are pushed to staff sockets as {type:'discord'}.
//
// Sandbox (rehearsal) events expire: after `expiresAt` they answer 410 `expired` and are purged
// by a scheduled job.
// Deleted events (by the admin or the organizer) answer 410 `deleted` at once. The admin can
// restore them for DELETE_GRACE_DAYS; then the scheduled job wipes them. Deleting an event also
// deletes its rehearsal copies (and restoring it restores the copies deleted with it).

import { z } from 'zod';
import type { CasterState } from './delay';
import { PrivateTeamInfoSchema, type DiscordStatus } from './discord';
import { EventInputSchema, I18nTextSchema, IdSchema, TextFormatListSchema, type EventInput, type LogEntry } from './schema';
import type { OverlayData, OverlaySelection } from './overlayData';
import type { I18nText, Mode, Role, TournamentState } from './types';

export interface ApiError {
  error: string;
  /** Index in a batch that failed. */
  index?: number;
  message?: string;
}

export interface RegistryEntry {
  id: string;
  name: string;
  mode: Mode;
  sandbox: boolean;
  createdAt: number;
  /** Source event of a rehearsal copy. */
  sandboxOf?: string | null;
  /** ms epoch after which a sandbox event is gone. */
  expiresAt?: number | null;
  /** ms epoch of a delete; null while the event is live. */
  deletedAt?: number | null;
  /** Who deleted it: the admin, the organizer, or `cascade` (its source event was deleted). */
  deletedBy?: DeletedBy | null;
  /** For `cascade`: the event whose delete took this one with it. */
  deletedWith?: string | null;
  /** ms epoch when a deleted event is wiped for good. */
  purgeAt?: number | null;
  /** Owning organization; null for events from before accounts existed (still on organizer links). */
  orgId?: string | null;
  orgName?: string | null;
}

export type DeletedBy = 'admin' | 'organizer' | 'cascade';
/** Days a deleted event is kept (restorable by the admin) before it is wiped. */
export const DELETE_GRACE_DAYS = 7;
export const DELETE_GRACE_MS = DELETE_GRACE_DAYS * 24 * 3_600_000;

/** Organizer delete: `name` must equal one of the event's names (primary, EN or JA), trimmed. */
export interface DeleteEventRequest {
  name: string;
}
export const DeleteEventRequestSchema = z.object({ name: z.string().max(200) });
export interface DeleteEventResponse {
  /** The event and its rehearsal copies that were deleted by this call. */
  deleted: string[];
  deletedAt: number;
  purgeAt: number;
}

/** Admin: an event's latest log entries, for a quick look at what happened last. */
export interface AdminActivityResponse {
  /** Latest entries, newest first. */
  entries: LogEntry[];
  /** Entries that `entries` refer to (targets of revokes) and that are not in `entries`. */
  related: LogEntry[];
  /** Total entries in the log. */
  total: number;
  actors: ActorInfo[];
  /** Head state, for names in descriptions. */
  state: TournamentState;
}
/** Admin bulk action. Events are handled oldest first, so a source is deleted before its copies. */
export const ADMIN_BULK_MAX = 50;
/**
 * Events the admin page sends per bulk request. Each event costs several registry queries and
 * room calls, and a Worker request has a subrequest limit, so big selections go in chunks.
 */
export const ADMIN_BULK_CHUNK = 10;
export const ADMIN_BULK_ACTIONS = ['delete', 'restore', 'purge'] as const;
export type AdminBulkAction = (typeof ADMIN_BULK_ACTIONS)[number];
export interface AdminBulkRequest {
  action: AdminBulkAction;
  ids: string[];
}
export const AdminBulkRequestSchema = z.object({
  action: z.enum(ADMIN_BULK_ACTIONS),
  ids: z.array(z.string().max(64)).min(1).max(ADMIN_BULK_MAX),
});
export interface AdminBulkResponse {
  /** Every event the action changed, including copies deleted, restored or wiped along with a selected one. */
  done: string[];
  /**
   * Selected events left as they were: `not_deleted` (restore/purge of a live event),
   * `already_deleted`, `unknown_event` (or already wiped with its source).
   */
  skipped: { id: string; error: string }[];
  failed: { id: string; error: string }[];
}
export const ADMIN_ACTIVITY_DEFAULT = 10;
export const ADMIN_ACTIVITY_MAX = 50;

export interface CreateEventRequest {
  name: I18nText;
  mode: Mode;
}
export interface CreateEventResponse {
  eventId: string;
}

export interface MeResponse {
  eventId: string;
  linkId: string;
  role: Role;
  label: string;
  /** Sandbox events: ms epoch when the event expires; null for normal events. */
  expiresAt?: number | null;
  /** True for a logged-in user (absent for links). */
  user?: boolean;
}

export interface LogResponse {
  /** True when `entries` replace everything the client holds (cursor moved backwards or `after` invalid). */
  reset: boolean;
  entries: LogEntry[];
  /** Last seq visible to this reader. */
  cursor: number;
  /** Seq allowed by the delay alone (delayed readers only). */
  horizon?: number;
  /** Reader sees beyond its delay horizon. */
  ahead?: boolean;
  /** Server clock (ms) when the response was produced; clients derive their clock offset from it. */
  serverNow?: number;
}

export interface SnapshotResponse {
  state: TournamentState;
  cursor: number;
  ahead?: boolean;
}

export interface AppendRequest {
  events: EventInput[];
}
export interface AppendResponse {
  entries: LogEntry[];
}

export interface ClaimInfo {
  matchupId: string;
  linkId: string;
  label: string;
  since: number;
}
export interface ClaimRequest {
  matchupId: string;
  /** Organizer/operator only: take over another link's claim. */
  force?: boolean;
}
export interface ClaimsResponse {
  claims: ClaimInfo[];
}

export interface LinkInfo {
  id: string;
  role: Role;
  label: string;
  /** caster: default delay; api: minimum delay. */
  delayMs: number;
  revoked: boolean;
  createdAt: number;
  /** Recreated from an import (starts revoked; stays true after reissue). Absent otherwise. */
  imported?: boolean;
}
export interface CreateLinkRequest {
  role: Exclude<Role, 'organizer'> | 'organizer';
  label: string;
  delayMs?: number;
}
export interface CreateLinkResponse {
  link: LinkInfo;
  token: string;
}

export interface CasterResponse {
  state: CasterState;
  serverNow?: number;
  cursor: number;
  horizon: number;
  ahead: boolean;
}
export interface CasterPatchRequest {
  patch: Partial<CasterState>;
  /** Required when lowering delay or moving the hold cursor past the horizon. */
  confirm?: boolean;
}
export interface CasterStepRequest {
  /** Number of log entries to advance (default 1); 'all' jumps to head. */
  count?: number | 'all';
  confirm?: boolean;
}

// ---- WebSocket ----
export type WsClientMessage =
  | { type: 'auth'; /** Absent on a login-session socket. */ token?: string; after?: number }
  | ({ type: 'auth'; token?: string; view: 'overlay' } & OverlaySelection)
  | { type: 'ping' };

export type WsServerMessage =
  | { type: 'welcome'; me: MeResponse; serverNow: number }
  | ({ type: 'log' } & LogResponse)
  | ({ type: 'overlay' } & OverlayData)
  | { type: 'claims'; claims: ClaimInfo[] }
  | ({ type: 'caster' } & CasterResponse)
  | ({ type: 'private' } & PrivateInfo)
  | ({ type: 'discord' } & DiscordStatus)
  | { type: 'error'; error: string; message?: string }
  | { type: 'pong' };

// ---- Client URLs ----
export const ROLE_PATH: Record<Role, string> = {
  organizer: 'organizer',
  operator: 'operator',
  inputter: 'input',
  caster: 'caster',
  api: 'api',
};

/** A role's page in an event (opened with a login; links add their token as #t=...). */
export const rolePagePath = (eventId: string, role: Role): string => `/e/${eventId}/${ROLE_PATH[role]}`;

export function linkUrl(origin: string, eventId: string, role: Role, token: string): string {
  return `${origin}${rolePagePath(eventId, role)}#t=${token}`;
}
export function overlayUrl(origin: string, eventId: string, casterToken: string): string {
  return `${origin}/e/${eventId}/overlay#t=${casterToken}`;
}

export const EVENT_ID_RE = /^[a-f0-9]{32}$/;

/** Error code for HTTP 429 (with a Retry-After header in seconds) and WS rate-limit errors. */
export const ERR_RATE_LIMITED = 'rate_limited';
/** WebSocket close codes used by the server. */
export const WS_CLOSE = {
  authTimeout: 4000,
  /** Bad, revoked or reissued token: do not reconnect with the same token. */
  unauthorized: 4001,
  /** Too many client messages: back off before reconnecting. */
  rateLimited: 4008,
  /** Sandbox event expired and purged: do not reconnect. */
  expired: 4010,
  /** Event deleted by the admin or the organizer: do not reconnect. */
  deleted: 4011,
  /** The logged-in user's role in this event changed: reconnect to continue with the new one. */
  accessChanged: 4012,
} as const;
export const TOKEN_RE = /^[a-f0-9]{64}$/;

// ---- Actors (history labels) ----
export interface ActorInfo {
  linkId: string;
  role: Role;
  label: string;
}
export interface ActorsResponse {
  actors: ActorInfo[];
}

// ---- Rehearsal (sandbox copy) ----
export const REHEARSAL_DEFAULT_TTL_HOURS = 72;
export const REHEARSAL_MAX_TTL_HOURS = 24 * 30;
export interface RehearsalRequest {
  /** Defaults to the source name prefixed with "[Rehearsal]". */
  name?: I18nText;
  /** Recreate the source's non-revoked links (same roles, labels, delays) with fresh tokens. */
  copyLinks?: boolean;
  /** Also copy operator slot overrides. */
  includeOverrides?: boolean;
  ttlHours?: number;
}
export interface RehearsalResponse {
  eventId: string;
  expiresAt: number;
  /** Only for a copy of an event without an organization; otherwise its organizers just open it. */
  organizer?: { linkId: string; token: string };
  /** Present when copyLinks: tokens are shown only once. */
  links: CreateLinkResponse[];
}
export const RehearsalRequestSchema = z.object({
  name: I18nTextSchema.optional(),
  copyLinks: z.boolean().optional(),
  includeOverrides: z.boolean().optional(),
  ttlHours: z.number().int().min(1).max(REHEARSAL_MAX_TTL_HOURS).optional(),
});

// ---- Export / import ----
export const EXPORT_FORMAT = 'dbd-tally-obs/export@1';
export const EXPORT_MAX_ENTRIES = 200_000;

export const LogEntrySchema = z.intersection(
  EventInputSchema,
  z.object({ seq: z.number().int().min(1), ts: z.number().int().min(0), actor: z.string().max(64) }),
);

export const ExportFileSchema = z.object({
  format: z.literal(EXPORT_FORMAT),
  exportedAt: z.number().int(),
  event: z.object({
    id: z.string().max(64),
    name: I18nTextSchema,
    mode: z.enum(['1v4', '1v1']),
    sandbox: z.boolean(),
  }),
  /** Link metadata only; never tokens or hashes. */
  links: z
    .array(
      z.object({
        id: IdSchema,
        role: z.enum(['organizer', 'operator', 'inputter', 'caster', 'api']),
        label: z.string().max(200),
        delayMs: z.number().int().min(0),
        revoked: z.boolean(),
        createdAt: z.number().int(),
      }),
    )
    .max(1000),
  entries: z.array(LogEntrySchema).max(EXPORT_MAX_ENTRIES),
  /** Staff-only private notes (optional; absent in exports from older versions). */
  private: z.lazy(() => PrivateInfoSchema).optional(),
});
export type ExportFile = z.infer<typeof ExportFileSchema>;

/**
 * Importing creates a new event with a new id that replays the exported log unchanged
 * (seq/ts/actor kept, so history and timers stay exact). Exported links are recreated as
 * revoked records (labels kept for history); organizers can reissue any imported link (except
 * organizer links) to activate it.
 */
export interface ImportRequest {
  file: ExportFile;
  /** Import as a sandbox event (expires like a rehearsal copy). */
  sandbox?: boolean;
  ttlHours?: number;
}
export const ImportRequestSchema = z.object({
  file: ExportFileSchema,
  sandbox: z.boolean().optional(),
  ttlHours: z.number().int().min(1).max(REHEARSAL_MAX_TTL_HOURS).optional(),
});

/** Structural checks for an import beyond the schema: contiguous seqs from 1, monotonic ts, revokes pointing back. */
export function findExportLogError(entries: readonly LogEntry[]): { error: string; index: number } | null {
  let prevTs = 0;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.seq !== i + 1) return { error: 'non_contiguous_seq', index: i };
    if (e.ts < prevTs) return { error: 'non_monotonic_ts', index: i };
    prevTs = e.ts;
    if (e.type === 'revoke' && e.payload.seq >= e.seq) return { error: 'invalid_revoke', index: i };
  }
  return null;
}

/** Like `findExportLogError`, returning only the error code (or null). */
export function checkExportLog(entries: readonly LogEntry[]): string | null {
  return findExportLogError(entries)?.error ?? null;
}

// ---- Private staff notes (participant-facing info; never in the public log) ----
export const PrivateEventInfoSchema = z.object({
  /** Appended to every participant call text (rules, offerings, check-in instructions...). */
  participantFooter: z
    .object({ primary: z.string().max(2000), en: z.string().max(2000).optional(), ja: z.string().max(2000).optional() })
    .optional(),
  /** Participant text formats; absent = the built-in defaults. Private: may hold literal staff-only text. */
  participantFormats: TextFormatListSchema.optional(),
});
export type PrivateEventInfo = z.infer<typeof PrivateEventInfoSchema>;

export const PrivateMatchupInfoSchema = z.object({
  /** Free text, e.g. "19:30" or "after matchup 3". */
  startTime: z.string().max(40).optional(),
  /** Lobby / room details for participants (codes, passwords). */
  lobby: z.string().max(400).optional(),
  note: z.string().max(800).optional(),
});
export type PrivateMatchupInfo = z.infer<typeof PrivateMatchupInfoSchema>;

export const PrivateInfoSchema = z.object({
  event: PrivateEventInfoSchema,
  matchups: z.record(IdSchema, PrivateMatchupInfoSchema),
  /** Discord mentions per team (absent in exports from older versions). */
  teams: z.record(IdSchema, PrivateTeamInfoSchema).default({}),
});
export type PrivateInfo = z.infer<typeof PrivateInfoSchema>;
export const emptyPrivateInfo = (): PrivateInfo => ({ event: {}, matchups: {}, teams: {} });
