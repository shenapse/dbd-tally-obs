// HTTP + WebSocket contract between the worker and its clients (web app and external API consumers).
//
// Auth: every /api/e/:eventId/* request carries `Authorization: Bearer <link token>`.
// Browsers keep tokens in the URL fragment (#t=...) so they never reach server logs.
// WebSocket clients authenticate with their first message ({type:'auth'}).
//
// Admin:
//   POST /api/admin/events               Bearer ADMIN_KEY  CreateEventRequest → CreateEventResponse
//   GET  /api/admin/events               Bearer ADMIN_KEY  → { events: RegistryEntry[] }
// Event (Bearer link token):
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
//   GET    /api/e/:id/caster             → CasterResponse                       (caster)
//   PATCH  /api/e/:id/caster             CasterPatchRequest → CasterResponse    (caster) 409 confirm_required
//   POST   /api/e/:id/caster/step        CasterStepRequest → CasterResponse     (caster) 409 confirm_required
//   GET    /api/e/:id/ws                 WebSocket upgrade

import type { CasterState } from './delay';
import type { EventInput, LogEntry } from './schema';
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
}

export interface CreateEventRequest {
  name: I18nText;
  mode: Mode;
}
export interface CreateEventResponse {
  eventId: string;
  organizer: { linkId: string; token: string };
}

export interface MeResponse {
  eventId: string;
  linkId: string;
  role: Role;
  label: string;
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
export type WsClientMessage = { type: 'auth'; token: string; after?: number } | { type: 'ping' };

export type WsServerMessage =
  | { type: 'welcome'; me: MeResponse; serverNow: number }
  | ({ type: 'log' } & LogResponse)
  | { type: 'claims'; claims: ClaimInfo[] }
  | ({ type: 'caster' } & CasterResponse)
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

export function linkUrl(origin: string, eventId: string, role: Role, token: string): string {
  return `${origin}/e/${eventId}/${ROLE_PATH[role]}#t=${token}`;
}
export function overlayUrl(origin: string, eventId: string, casterToken: string): string {
  return `${origin}/e/${eventId}/overlay#t=${casterToken}`;
}

export const EVENT_ID_RE = /^[a-f0-9]{32}$/;
export const TOKEN_RE = /^[a-f0-9]{64}$/;
