// Login sessions and access: who the caller is, and what they may do in an organization or event.

import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { TOKEN_RE, effectiveRole, randomHex, type ApiError, type GrantRole, type MemberRole, type UserEventRole, type UserInfo } from '@dto/core';
import { sha256Hex } from './auth';
import { clock, ensureSchema, eventTree, knownEvents, roomFor } from './registry';

export type Ctx = Context<{ Bindings: Env }>;

/** Thrown by route helpers; index.ts turns it into the JSON error response. */
export class ApiFail extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 410 | 503,
    readonly body: ApiError,
  ) {
    super(body.error);
  }
}
export const apiFail = (status: ApiFail['status'], error: string): never => {
  throw new ApiFail(status, { error });
};

const DAY_MS = 24 * 3_600_000;
export const SESSION_TTL_MS = 30 * DAY_MS;
/** A session is extended when the app loads and it is at least this old, so active users stay logged in. */
const SESSION_REFRESH_MS = DAY_MS;

/** The app's public origin. PUBLIC_ORIGIN is only needed behind a proxy that rewrites the host. */
export const appOrigin = (c: Ctx): string => c.env.PUBLIC_ORIGIN || new URL(c.req.url).origin;

/**
 * Cookie name and attributes. `__Host-` (HTTPS) keeps sibling hosts and plain HTTP from setting it;
 * local dev on http://localhost uses an unprefixed one.
 */
export function cookieSpec(c: Ctx, name: 'dto_session' | 'dto_oauth') {
  const secure = appOrigin(c).startsWith('https:');
  return {
    name: secure ? `__Host-${name}` : name,
    options: { path: '/', httpOnly: true, secure, sameSite: 'Lax' } as const,
  };
}

export function sessionToken(c: Ctx): string | null {
  const t = getCookie(c, cookieSpec(c, 'dto_session').name);
  return t && TOKEN_RE.test(t) ? t : null;
}

function writeSessionCookie(c: Ctx, token: string): void {
  const { name, options } = cookieSpec(c, 'dto_session');
  setCookie(c, name, token, { ...options, maxAge: SESSION_TTL_MS / 1000 });
}

/**
 * CSRF guard for cookie-authenticated requests: anything that changes state, and WebSocket upgrades
 * (not covered by CORS), must come from the app's own pages. SameSite=Lax alone would let other
 * hosts of the same site through.
 */
export function assertSameOrigin(c: Ctx): void {
  const safe = ['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && c.req.header('Upgrade')?.toLowerCase() !== 'websocket';
  if (!safe && c.req.header('Origin') !== appOrigin(c)) apiFail(403, 'bad_origin');
}

// ---- Users ----

export interface UserRow {
  id: string;
  provider: string;
  provider_id: string;
  username: string;
  display_name: string;
  avatar: string | null;
}

/** Discord user ids listed in ADMIN_DISCORD_IDS (comma or space separated). */
export function isAdminUser(env: Env, u: Pick<UserRow, 'provider' | 'provider_id'>): boolean {
  return u.provider === 'discord' && (env.ADMIN_DISCORD_IDS ?? '').split(/[\s,]+/).includes(u.provider_id);
}

export function userInfo(u: UserRow): UserInfo {
  return {
    id: u.id,
    name: u.display_name,
    username: u.username,
    avatarUrl: u.avatar ? `https://cdn.discordapp.com/avatars/${u.provider_id}/${u.avatar}.png?size=64` : null,
  };
}

/** Create or update the user of a provider account. Returns the user id. */
export async function upsertUser(env: Env, u: Omit<UserRow, 'id'>): Promise<string> {
  await ensureSchema(env);
  const now = clock.now();
  const row = await env.REGISTRY.prepare(
    `INSERT INTO users (id, provider, provider_id, username, display_name, avatar, created_at, last_login_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
     ON CONFLICT (provider, provider_id) DO UPDATE SET username = excluded.username, display_name = excluded.display_name,
       avatar = excluded.avatar, last_login_at = excluded.last_login_at
     RETURNING id`,
  )
    .bind(randomHex(12), u.provider, u.provider_id, u.username, u.display_name, u.avatar, now)
    .first<{ id: string }>();
  return row!.id;
}

/** Start a session. Returns its token; only the hash is stored. */
export async function createSession(env: Env, userId: string): Promise<string> {
  await ensureSchema(env);
  const token = randomHex(32);
  const now = clock.now();
  await env.REGISTRY.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256Hex(token), userId, now, now + SESSION_TTL_MS)
    .run();
  return token;
}

export async function startSession(c: Ctx, userId: string): Promise<void> {
  writeSessionCookie(c, await createSession(c.env, userId));
}

export async function endSession(c: Ctx): Promise<void> {
  const token = sessionToken(c);
  if (token) {
    await ensureSchema(c.env);
    await c.env.REGISTRY.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  }
  const { name, options } = cookieSpec(c, 'dto_session');
  setCookie(c, name, '', { ...options, maxAge: 0 });
}

/** The logged-in user, or null. */
export async function currentUser(c: Ctx): Promise<(UserRow & { expires_at: number }) | null> {
  const token = sessionToken(c);
  if (!token) return null;
  assertSameOrigin(c);
  await ensureSchema(c.env);
  return c.env.REGISTRY.prepare(
    'SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?',
  )
    .bind(await sha256Hex(token), clock.now())
    .first<UserRow & { expires_at: number }>();
}

export async function requireUser(c: Ctx): Promise<UserRow> {
  return (await currentUser(c)) ?? apiFail(401, 'login_required');
}

/** Extend a session that is being used, in the registry and in the browser. */
export async function refreshSession(c: Ctx, expiresAt: number): Promise<void> {
  const token = sessionToken(c);
  const now = clock.now();
  if (!token || expiresAt - now > SESSION_TTL_MS - SESSION_REFRESH_MS) return;
  await c.env.REGISTRY.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?')
    .bind(now + SESSION_TTL_MS, await sha256Hex(token))
    .run();
  writeSessionCookie(c, token);
}

// ---- Access ----

/** A logged-in user as an event room sees them. Resolved by the worker; the room trusts it. */
export interface RoomUser {
  userId: string;
  name: string;
  role: UserEventRole;
  /** When the role was read (ms). A room refuses identities older than the user's last role change. */
  at: number;
}

/** History label of an admin working in an event they are not an organizer of. */
const roomName = (u: UserRow, asAdmin: boolean) => (asAdmin ? `${u.display_name} (admin)` : u.display_name);

export function ownerOf(c: Ctx, user: UserRow, member: MemberRole | null): RoomUser {
  return { userId: user.id, name: roomName(user, member !== 'organizer' && isAdminUser(c.env, user)), role: 'organizer', at: Date.now() };
}

/** The caller's role in an event from their login session. null: not logged in. 403 `no_access`: no role in it. */
export async function eventUser(c: Ctx, eventId: string): Promise<RoomUser | null> {
  const token = sessionToken(c);
  if (!token) return null;
  assertSameOrigin(c);
  await ensureSchema(c.env);
  const at = Date.now();
  const row = await c.env.REGISTRY.prepare(
    `SELECT u.*, m.role AS member_role, r.role AS event_role
     FROM sessions s JOIN users u ON u.id = s.user_id
     LEFT JOIN events e ON e.id = ?1
     LEFT JOIN org_members m ON m.org_id = e.org_id AND m.user_id = u.id
     LEFT JOIN event_roles r ON r.event_id = e.id AND r.user_id = u.id
     WHERE s.token_hash = ?2 AND s.expires_at > ?3`,
  )
    .bind(eventId, await sha256Hex(token), clock.now())
    .first<UserRow & { member_role: MemberRole | null; event_role: GrantRole | null }>();
  if (!row) return null;
  const admin = isAdminUser(c.env, row);
  const role = admin ? 'organizer' : effectiveRole(row.member_role, row.event_role);
  if (!role) return apiFail(403, 'no_access');
  return { userId: row.id, name: roomName(row, admin && row.member_role !== 'organizer'), role, at };
}

export async function requireEventOrganizer(c: Ctx, eventId: string): Promise<RoomUser> {
  const u = (await eventUser(c, eventId)) ?? apiFail(401, 'login_required');
  if (u.role !== 'organizer') apiFail(403, 'forbidden');
  return u;
}

export interface OrgAccess {
  user: UserRow;
  org: { id: string; name: string };
  /** The caller's own membership (null for an admin who is not a member). */
  member: MemberRole | null;
  organizer: boolean;
}

/** The caller's access to an organization. 404 `unknown_org` for outsiders, so ids can't be probed. */
export async function orgAccess(c: Ctx, orgId: string): Promise<OrgAccess> {
  const user = await requireUser(c);
  const row = await c.env.REGISTRY.prepare(
    'SELECT o.id, o.name, m.role FROM orgs o LEFT JOIN org_members m ON m.org_id = o.id AND m.user_id = ? WHERE o.id = ?',
  )
    .bind(user.id, orgId)
    .first<{ id: string; name: string; role: MemberRole | null }>();
  const admin = isAdminUser(c.env, user);
  if (!row || (!row.role && !admin)) return apiFail(404, 'unknown_org');
  return { user, org: { id: row.id, name: row.name }, member: row.role, organizer: admin || row.role === 'organizer' };
}

export async function requireOrgOrganizer(c: Ctx, orgId: string): Promise<OrgAccess> {
  const a = await orgAccess(c, orgId);
  if (!a.organizer) apiFail(403, 'forbidden');
  return a;
}

// ---- Keeping rooms in step ----

const SYNC_CHUNK = 20;

/**
 * After a role change: tell the rooms, so open sockets, claims and overlay tokens follow at once.
 * (Every new request is checked against the registry anyway.) Deleted events are included: they can
 * be restored. Throws if a room can't be reached; callers' changes are idempotent, so they can be retried.
 */
export async function syncUserAccess(env: Env, orgId: string, userId: string, eventId?: string): Promise<void> {
  const { results } = await env.REGISTRY.prepare(
    `SELECT e.id, m.role AS member_role, r.role AS event_role FROM events e
     LEFT JOIN org_members m ON m.org_id = e.org_id AND m.user_id = ?1
     LEFT JOIN event_roles r ON r.event_id = e.id AND r.user_id = ?1
     WHERE e.org_id = ?2 AND (?3 IS NULL OR e.id = ?3)`,
  )
    .bind(userId, orgId, eventId ?? null)
    .all<{ id: string; member_role: MemberRole | null; event_role: GrantRole | null }>();
  const at = Date.now();
  for (let i = 0; i < results.length; i += SYNC_CHUNK) {
    await Promise.all(
      results.slice(i, i + SYNC_CHUNK).map((r) => roomFor(env, r.id).syncUser(userId, effectiveRole(r.member_role, r.event_role), at)),
    );
  }
}

/**
 * Give an event from before accounts existed (and its rehearsal copies) to an organization. Its
 * organizer links stop working; all other links stay. Safe to repeat for the same organization.
 */
export async function adoptEvent(env: Env, eventId: string, orgId: string): Promise<void> {
  const ids = (await eventTree(env, eventId)).map((r) => r.id);
  await env.REGISTRY.batch(
    ids.map((id) => env.REGISTRY.prepare('UPDATE events SET org_id = ? WHERE id = ? AND org_id IS NULL').bind(orgId, id)),
  );
  const { results } = await env.REGISTRY.prepare(`SELECT id, org_id FROM events WHERE id IN (${ids.map(() => '?').join(',')})`)
    .bind(...ids)
    .all<{ id: string; org_id: string | null }>();
  if (results.find((r) => r.id === eventId)?.org_id !== orgId) apiFail(409, 'already_in_org');
  await Promise.all(results.filter((r) => r.org_id === orgId).map((r) => roomFor(env, r.id).adoptOrg()));
  for (const id of ids) knownEvents.delete(id);
}
