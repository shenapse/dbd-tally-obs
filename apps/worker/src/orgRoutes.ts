// Organizations: members, invites, their events, and per-event staff roles.

import type { Hono } from 'hono';
import {
  ClaimEventRequestSchema,
  CreateInviteRequestSchema,
  EVENT_ID_RE,
  I18nTextSchema,
  InviteTokenRequestSchema,
  OrgNameRequestSchema,
  SetEventRoleRequestSchema,
  SetMemberRequestSchema,
  effectiveRole,
  randomHex,
  type AcceptInviteResponse,
  type AdminCreateOrgResponse,
  type AdminOrg,
  type CreateEventResponse,
  type CreateInviteResponse,
  type EventStaffResponse,
  type GrantRole,
  type InvitePreview,
  type MemberRole,
  type Mode,
  type OrgDetail,
  type OrgInvite,
  type OrgSummary,
} from '@dto/core';
import { z } from 'zod';
import { linkToken, sha256Hex } from './auth';
import {
  ApiFail,
  adoptEvent,
  apiFail,
  orgAccess,
  ownerOf,
  requireEventOrganizer,
  requireOrgOrganizer,
  requireUser,
  syncUserAccess,
  userInfo,
  type Ctx,
  type UserRow,
} from './accounts';
import { clock, ensureSchema, jsonBody, registerEvent, roomFor, unwrap } from './registry';

/** Max body of POST /api/orgs/:orgId/import. */
export const IMPORT_MAX_BYTES = 50 * 1024 * 1024;
const CREATE_EVENT_MAX_BODY = 16 * 1024;
const SMALL_BODY = 4 * 1024;
const HOUR_MS = 3_600_000;

const CreateEventSchema = z.object({
  name: I18nTextSchema,
  mode: z.enum(['1v4', '1v1']),
});

/** Parse and validate a JSON body, or return the error response. */
async function body<S extends z.ZodType>(c: Ctx, schema: S, maxBytes = SMALL_BODY): Promise<{ data: z.output<S> } | { res: Response }> {
  const parsed = await jsonBody(c, maxBytes);
  if ('res' in parsed) return parsed;
  const p = schema.safeParse(parsed.value);
  if (!p.success) return { res: c.json({ error: 'invalid_request', message: p.error.issues[0]?.message }, 400) };
  return { data: p.data };
}

interface InviteRow {
  id: string;
  role: MemberRole;
  max_uses: number;
  uses: number;
  expires_at: number;
  created_at: number;
}
const inviteInfo = (r: InviteRow): OrgInvite => ({
  id: r.id,
  role: r.role,
  maxUses: r.max_uses,
  uses: r.uses,
  expiresAt: r.expires_at,
  createdAt: r.created_at,
});

async function createInvite(
  c: Ctx,
  orgId: string,
  createdBy: string,
  req: { role: MemberRole; maxUses: number; ttlHours: number },
): Promise<CreateInviteResponse> {
  const token = randomHex(32);
  const now = clock.now();
  const row: InviteRow = {
    id: randomHex(6),
    role: req.role,
    max_uses: req.role === 'organizer' ? 1 : req.maxUses,
    uses: 0,
    expires_at: now + req.ttlHours * HOUR_MS,
    created_at: now,
  };
  await c.env.REGISTRY.prepare(
    'INSERT INTO org_invites (id, token_hash, org_id, role, max_uses, uses, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)',
  )
    .bind(row.id, await sha256Hex(token), orgId, row.role, row.max_uses, row.expires_at, createdBy, now)
    .run();
  return { invite: inviteInfo(row), token };
}

/** The usable invite of a token, or 404 `invalid_invite` (unknown, used up, expired or withdrawn). */
async function findInvite(c: Ctx, tokenHash: string): Promise<{ org_id: string; org_name: string; role: MemberRole }> {
  await ensureSchema(c.env);
  const row = await c.env.REGISTRY.prepare(
    `SELECT i.org_id, o.name AS org_name, i.role FROM org_invites i JOIN orgs o ON o.id = i.org_id
     WHERE i.token_hash = ? AND i.uses < i.max_uses AND i.expires_at > ?`,
  )
    .bind(tokenHash, clock.now())
    .first<{ org_id: string; org_name: string; role: MemberRole }>();
  return row ?? apiFail(404, 'invalid_invite');
}

async function eventStaff(c: Ctx, eventId: string): Promise<EventStaffResponse> {
  const org = await c.env.REGISTRY.prepare('SELECT o.id, o.name FROM events e JOIN orgs o ON o.id = e.org_id WHERE e.id = ?')
    .bind(eventId)
    .first<{ id: string; name: string }>();
  if (!org) return apiFail(409, 'no_org');
  const { results } = await c.env.REGISTRY.prepare(
    `SELECT u.*, m.role AS org_role, r.role AS override FROM org_members m JOIN users u ON u.id = m.user_id
     LEFT JOIN event_roles r ON r.event_id = ? AND r.user_id = u.id
     WHERE m.org_id = ? ORDER BY m.joined_at, u.id`,
  )
    .bind(eventId, org.id)
    .all<UserRow & { org_role: MemberRole; override: GrantRole | null }>();
  return { org, members: results.map((r) => ({ ...userInfo(r), orgRole: r.org_role, override: r.override })) };
}

export function registerOrgRoutes(app: Hono<{ Bindings: Env }>): void {
  // ---- Organization ----

  app.get('/api/orgs/:orgId', async (c) => {
    const a = await orgAccess(c, c.req.param('orgId'));
    const db = c.env.REGISTRY;
    const { results } = await db
      .prepare(
        `SELECT e.id, e.name, e.mode, e.sandbox, e.created_at, e.expires_at, r.role AS event_role FROM events e
         LEFT JOIN event_roles r ON r.event_id = e.id AND r.user_id = ?
         WHERE e.org_id = ? AND e.deleted_at IS NULL AND (e.expires_at IS NULL OR e.expires_at > ?)
         ORDER BY e.created_at DESC, e.id`,
      )
      .bind(a.user.id, a.org.id, clock.now())
      .all<{
        id: string;
        name: string;
        mode: Mode;
        sandbox: number;
        created_at: number;
        expires_at: number | null;
        event_role: GrantRole | null;
      }>();
    const detail: OrgDetail = {
      org: { ...a.org, role: a.organizer ? 'organizer' : a.member! },
      events: results.flatMap((e) => {
        const role = a.organizer ? 'organizer' : effectiveRole(a.member, e.event_role);
        if (!role) return [];
        return [{ id: e.id, name: e.name, mode: e.mode, sandbox: !!e.sandbox, createdAt: e.created_at, expiresAt: e.expires_at, role }];
      }),
    };
    if (a.organizer) {
      const members = await db
        .prepare('SELECT u.*, m.role, m.joined_at FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? ORDER BY m.joined_at, u.id')
        .bind(a.org.id)
        .all<UserRow & { role: MemberRole; joined_at: number }>();
      detail.members = members.results.map((m) => ({ ...userInfo(m), role: m.role, joinedAt: m.joined_at }));
      const invites = await db
        .prepare('SELECT * FROM org_invites WHERE org_id = ? AND uses < max_uses AND expires_at > ? ORDER BY created_at DESC, id')
        .bind(a.org.id, clock.now())
        .all<InviteRow>();
      detail.invites = invites.results.map(inviteInfo);
    }
    return c.json(detail);
  });

  app.patch('/api/orgs/:orgId', async (c) => {
    const a = await requireOrgOrganizer(c, c.req.param('orgId'));
    const b = await body(c, OrgNameRequestSchema);
    if ('res' in b) return b.res;
    await c.env.REGISTRY.prepare('UPDATE orgs SET name = ? WHERE id = ?').bind(b.data.name, a.org.id).run();
    return c.json({ id: a.org.id, name: b.data.name, role: 'organizer' } satisfies OrgSummary);
  });

  app.post('/api/orgs/:orgId/events', async (c) => {
    const a = await requireOrgOrganizer(c, c.req.param('orgId'));
    const b = await body(c, CreateEventSchema, CREATE_EVENT_MAX_BODY);
    if ('res' in b) return b.res;
    const { name, mode } = b.data;
    const eventId = randomHex(16);
    await roomFor(c.env, eventId).init({ eventId, name, mode, owner: ownerOf(c, a.user, a.member) });
    await registerEvent(c.env, { id: eventId, name: name.primary, mode, sandbox: false, orgId: a.org.id });
    return c.json({ eventId } satisfies CreateEventResponse, 201);
  });

  // Import an export file as a new event. The body is streamed to the new room (it may be larger
  // than an RPC message), which validates and replays it.
  app.post('/api/orgs/:orgId/import', async (c) => {
    const a = await requireOrgOrganizer(c, c.req.param('orgId'));
    const len = Number(c.req.header('Content-Length') ?? 0);
    if (len > IMPORT_MAX_BYTES) return c.json({ error: 'payload_too_large' }, 413);
    const stream = c.req.raw.body;
    if (!stream) return c.json({ error: 'invalid_json' }, 400);
    const eventId = randomHex(16);
    const r = unwrap(c, await roomFor(c.env, eventId).importEvent(eventId, stream, IMPORT_MAX_BYTES, clock.now(), ownerOf(c, a.user, a.member)));
    if (r.res) return r.res;
    const { name, mode, sandbox, expiresAt } = r.value;
    await registerEvent(c.env, { id: eventId, name: name.primary, mode, sandbox, expiresAt, orgId: a.org.id });
    return c.json({ eventId } satisfies CreateEventResponse, 201);
  });

  // ---- Members ----

  app.put('/api/orgs/:orgId/members/:userId', async (c) => {
    const a = await requireOrgOrganizer(c, c.req.param('orgId'));
    const userId = c.req.param('userId');
    const b = await body(c, SetMemberRequestSchema);
    if ('res' in b) return b.res;
    // One statement, so two organizers demoting each other can't leave the organization without any.
    const r = await c.env.REGISTRY.prepare(
      `UPDATE org_members SET role = ?1 WHERE org_id = ?2 AND user_id = ?3 AND (?1 = 'organizer' OR role <> 'organizer'
         OR (SELECT COUNT(*) FROM org_members WHERE org_id = ?2 AND role = 'organizer') > 1)`,
    )
      .bind(b.data.role, a.org.id, userId)
      .run();
    if (!r.meta.changes) {
      const row = await c.env.REGISTRY.prepare('SELECT role FROM org_members WHERE org_id = ? AND user_id = ?').bind(a.org.id, userId).first();
      return row ? c.json({ error: 'last_organizer' }, 409) : c.json({ error: 'unknown_member' }, 404);
    }
    await syncUserAccess(c.env, a.org.id, userId);
    return c.json({ ok: true });
  });

  app.delete('/api/orgs/:orgId/members/:userId', async (c) => {
    const a = await orgAccess(c, c.req.param('orgId'));
    const userId = c.req.param('userId');
    if (!a.organizer && a.user.id !== userId) return c.json({ error: 'forbidden' }, 403);
    const db = c.env.REGISTRY;
    await db.batch([
      db
        .prepare(
          `DELETE FROM org_members WHERE org_id = ?1 AND user_id = ?2 AND (role <> 'organizer'
             OR (SELECT COUNT(*) FROM org_members WHERE org_id = ?1 AND role = 'organizer') > 1)`,
        )
        .bind(a.org.id, userId),
      // Per-event roles go too, so they don't come back if the user joins again.
      db
        .prepare(
          `DELETE FROM event_roles WHERE user_id = ?2 AND event_id IN (SELECT id FROM events WHERE org_id = ?1)
             AND NOT EXISTS (SELECT 1 FROM org_members WHERE org_id = ?1 AND user_id = ?2)`,
        )
        .bind(a.org.id, userId),
    ]);
    const left = await db.prepare('SELECT role FROM org_members WHERE org_id = ? AND user_id = ?').bind(a.org.id, userId).first();
    if (left) return c.json({ error: 'last_organizer' }, 409);
    // Not a member (any more): still sync, so a retry after a failed sync finishes the job.
    await syncUserAccess(c.env, a.org.id, userId);
    return c.json({ ok: true });
  });

  // ---- Invites ----

  app.post('/api/orgs/:orgId/invites', async (c) => {
    const a = await requireOrgOrganizer(c, c.req.param('orgId'));
    const b = await body(c, CreateInviteRequestSchema);
    if ('res' in b) return b.res;
    return c.json(await createInvite(c, a.org.id, a.user.id, b.data), 201);
  });

  app.delete('/api/orgs/:orgId/invites/:inviteId', async (c) => {
    const a = await requireOrgOrganizer(c, c.req.param('orgId'));
    await c.env.REGISTRY.prepare('DELETE FROM org_invites WHERE org_id = ? AND id = ?').bind(a.org.id, c.req.param('inviteId')).run();
    return c.json({ ok: true });
  });

  app.post('/api/invites/preview', async (c) => {
    const b = await body(c, InviteTokenRequestSchema);
    if ('res' in b) return b.res;
    const i = await findInvite(c, await sha256Hex(b.data.token));
    return c.json({ orgName: i.org_name, role: i.role } satisfies InvitePreview);
  });

  app.post('/api/invites/accept', async (c) => {
    const user = await requireUser(c);
    const b = await body(c, InviteTokenRequestSchema);
    if ('res' in b) return b.res;
    const hash = await sha256Hex(b.data.token);
    const i = await findInvite(c, hash);
    const db = c.env.REGISTRY;
    const now = clock.now();
    // A batch is one transaction: the invite is counted only if this added a member, and never
    // beyond its limit. An existing member keeps their role.
    const [added] = await db.batch([
      db
        .prepare(
          `INSERT INTO org_members (org_id, user_id, role, joined_at)
           SELECT org_id, ?1, role, ?2 FROM org_invites WHERE token_hash = ?3 AND uses < max_uses AND expires_at > ?2
           ON CONFLICT (org_id, user_id) DO NOTHING`,
        )
        .bind(user.id, now, hash),
      db.prepare('UPDATE org_invites SET uses = uses + 1 WHERE token_hash = ? AND changes() > 0').bind(hash),
    ]);
    const row = await db.prepare('SELECT role FROM org_members WHERE org_id = ? AND user_id = ?').bind(i.org_id, user.id).first<{ role: MemberRole }>();
    // Someone else took the last use in the meantime.
    if (!row) return c.json({ error: 'invalid_invite' }, 404);
    return c.json({
      org: { id: i.org_id, name: i.org_name, role: row.role },
      alreadyMember: !added!.meta.changes,
    } satisfies AcceptInviteResponse);
  });

  // ---- Per-event roles (the /api/e/* middleware has already checked that the event is live) ----

  app.get('/api/e/:eventId/staff', async (c) => {
    const eventId = c.req.param('eventId');
    await requireEventOrganizer(c, eventId);
    return c.json(await eventStaff(c, eventId));
  });

  app.put('/api/e/:eventId/staff/:userId', async (c) => {
    const eventId = c.req.param('eventId');
    const userId = c.req.param('userId');
    await requireEventOrganizer(c, eventId);
    const b = await body(c, SetEventRoleRequestSchema);
    if ('res' in b) return b.res;
    const staff = await eventStaff(c, eventId);
    const m = staff.members.find((x) => x.id === userId);
    if (!m) return c.json({ error: 'unknown_member' }, 404);
    if (m.orgRole === 'organizer') return c.json({ error: 'organizer_full_access' }, 409);
    const db = c.env.REGISTRY;
    if (b.data.role === null) await db.prepare('DELETE FROM event_roles WHERE event_id = ? AND user_id = ?').bind(eventId, userId).run();
    else {
      await db
        .prepare('INSERT INTO event_roles (event_id, user_id, role) VALUES (?, ?, ?) ON CONFLICT (event_id, user_id) DO UPDATE SET role = excluded.role')
        .bind(eventId, userId, b.data.role)
        .run();
    }
    await syncUserAccess(c.env, staff.org.id, userId, eventId);
    return c.json(await eventStaff(c, eventId));
  });

  // Proof of ownership is the event's organizer link token; the target needs the caller's session.
  app.post('/api/e/:eventId/claim-org', async (c) => {
    const eventId = c.req.param('eventId');
    const b = await body(c, ClaimEventRequestSchema);
    if ('res' in b) return b.res;
    const a = await requireOrgOrganizer(c, b.data.orgId);
    const cur = await c.env.REGISTRY.prepare('SELECT org_id FROM events WHERE id = ?').bind(eventId).first<{ org_id: string | null }>();
    if (cur?.org_id !== a.org.id) {
      const r = unwrap(c, await roomFor(c.env, eventId).checkOrganizer({ token: linkToken(c.req.raw) }));
      if (r.res) return r.res;
    }
    await adoptEvent(c.env, eventId, a.org.id);
    return c.json({ ok: true });
  });

  // ---- Admin (index.ts has already checked the caller) ----

  app.get('/api/admin/orgs', async (c) => {
    const { results } = await c.env.REGISTRY.prepare(
      `SELECT o.id, o.name, o.created_at,
         (SELECT COUNT(*) FROM org_members m WHERE m.org_id = o.id) AS members,
         (SELECT COUNT(*) FROM org_members m WHERE m.org_id = o.id AND m.role = 'organizer') AS organizers,
         (SELECT COUNT(*) FROM events e WHERE e.org_id = o.id AND e.deleted_at IS NULL) AS events
       FROM orgs o ORDER BY o.created_at DESC, o.id`,
    ).all<Omit<AdminOrg, 'createdAt'> & { created_at: number }>();
    return c.json({ orgs: results.map(({ created_at, ...o }): AdminOrg => ({ ...o, createdAt: created_at })) });
  });

  app.post('/api/admin/orgs', async (c) => {
    const user = await requireUser(c);
    const b = await body(c, OrgNameRequestSchema);
    if ('res' in b) return b.res;
    const org = { id: randomHex(8), name: b.data.name };
    await c.env.REGISTRY.prepare('INSERT INTO orgs (id, name, created_at) VALUES (?, ?, ?)').bind(org.id, org.name, clock.now()).run();
    const invite = await createInvite(c, org.id, user.id, { role: 'organizer', maxUses: 1, ttlHours: 24 * 7 });
    return c.json({ org, invite } satisfies AdminCreateOrgResponse, 201);
  });

  app.put('/api/admin/events/:eventId/org', async (c) => {
    const eventId = c.req.param('eventId');
    const b = await body(c, ClaimEventRequestSchema);
    if ('res' in b) return b.res;
    const db = c.env.REGISTRY;
    if (!EVENT_ID_RE.test(eventId) || !(await db.prepare('SELECT id FROM events WHERE id = ?').bind(eventId).first())) {
      throw new ApiFail(404, { error: 'unknown_event' });
    }
    if (!(await db.prepare('SELECT id FROM orgs WHERE id = ?').bind(b.data.orgId).first())) throw new ApiFail(404, { error: 'unknown_org' });
    await adoptEvent(c.env, eventId, b.data.orgId);
    return c.json({ ok: true });
  });
}
