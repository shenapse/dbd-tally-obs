// Accounts, organizations and invites: HTTP contract and role resolution.
//
// Browsers log in with Discord and get an HttpOnly session cookie. Every endpoint below uses that
// cookie; requests that change something must come from the app's own origin.
//
//   GET    /api/auth/discord/login?next=/path   → redirect to Discord
//   GET    /api/auth/discord/callback           → sets the session, redirects to `next`
//   GET    /api/auth/me                         → AuthMeResponse   (user: null when logged out)
//   POST   /api/auth/logout                     → { ok: true }
//   GET    /api/orgs/:orgId                     → OrgDetail        (members; organizers get members and invites)
//   PATCH  /api/orgs/:orgId                     OrgNameRequest → OrgSummary                      (organizer)
//   POST   /api/orgs/:orgId/events              CreateEventRequest → CreateEventResponse         (organizer)
//   POST   /api/orgs/:orgId/import              ImportRequest → CreateEventResponse              (organizer)
//   PUT    /api/orgs/:orgId/members/:userId     SetMemberRequest → { ok }                        (organizer)
//   DELETE /api/orgs/:orgId/members/:userId     → { ok }                          (organizer, or oneself: leave)
//   POST   /api/orgs/:orgId/invites             CreateInviteRequest → CreateInviteResponse       (organizer)
//   DELETE /api/orgs/:orgId/invites/:inviteId   → { ok }                                         (organizer)
//   POST   /api/invites/preview                 InviteTokenRequest → InvitePreview               (no login)
//   POST   /api/invites/accept                  InviteTokenRequest → AcceptInviteResponse
//   GET    /api/e/:id/staff                     → EventStaffResponse                             (organizer)
//   PUT    /api/e/:id/staff/:userId             SetEventRoleRequest → EventStaffResponse         (organizer)
//   POST   /api/e/:id/claim-org                 ClaimEventRequest → { ok }
//          Moves an event from before accounts existed into an organization. Needs the event's
//          organizer link token (Bearer) and the session of an organizer of that organization.
//
// Admins are the Discord user ids in the Worker setting ADMIN_DISCORD_IDS. They act as organizer in
// every organization and event.

import { z } from 'zod';
import type { Mode, Role } from './types';

/** What an organizer can give a staff member. `none`: no access. */
export const GRANT_ROLES = ['operator', 'inputter', 'caster', 'none'] as const;
export type GrantRole = (typeof GRANT_ROLES)[number];
/** Role in an organization: organizer, or the default role in all of its events. */
export const MEMBER_ROLES = ['organizer', ...GRANT_ROLES] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];
/** Roles a logged-in user can hold in an event. */
export type UserEventRole = Exclude<Role, 'api'>;

/**
 * A member's role in one event: organizers always have full access; for everyone else the event's
 * own setting wins over the organization default. null = no access.
 */
export function effectiveRole(member: MemberRole | null | undefined, override: GrantRole | null | undefined): UserEventRole | null {
  if (!member) return null;
  if (member === 'organizer') return 'organizer';
  const r = override ?? member;
  return r === 'none' ? null : r;
}

export interface UserInfo {
  id: string;
  /** Discord display name. */
  name: string;
  /** Discord username (unique handle). */
  username: string;
  avatarUrl: string | null;
}

export interface OrgSummary {
  id: string;
  name: string;
  role: MemberRole;
}

export interface AuthMeResponse {
  /** False when the server has no Discord app configured. */
  loginEnabled: boolean;
  user: (UserInfo & { admin: boolean }) | null;
  orgs: OrgSummary[];
}

export interface OrgMember extends UserInfo {
  role: MemberRole;
  joinedAt: number;
}

export interface OrgInvite {
  id: string;
  role: MemberRole;
  maxUses: number;
  uses: number;
  expiresAt: number;
  createdAt: number;
}

export interface OrgEvent {
  id: string;
  name: string;
  mode: Mode;
  sandbox: boolean;
  createdAt: number;
  expiresAt: number | null;
  /** The caller's role in this event. */
  role: UserEventRole;
}

export interface OrgDetail {
  org: OrgSummary;
  /** Events the caller can open, newest first. */
  events: OrgEvent[];
  /** Organizers only. */
  members?: OrgMember[];
  /** Organizers only: invites that can still be used. */
  invites?: OrgInvite[];
}

const OrgNameSchema = z.string().trim().min(1).max(80);
export const OrgNameRequestSchema = z.object({ name: OrgNameSchema });
export type OrgNameRequest = z.infer<typeof OrgNameRequestSchema>;

export const SetMemberRequestSchema = z.object({ role: z.enum(MEMBER_ROLES) });
export type SetMemberRequest = z.infer<typeof SetMemberRequestSchema>;

/** `role: null` = use the organization default again. */
export const SetEventRoleRequestSchema = z.object({ role: z.enum(GRANT_ROLES).nullable() });
export type SetEventRoleRequest = z.infer<typeof SetEventRoleRequestSchema>;

export interface EventStaffMember extends UserInfo {
  /** Role in the organization (the default for this event). */
  orgRole: MemberRole;
  /** This event's own setting, if any. */
  override: GrantRole | null;
}
export interface EventStaffResponse {
  org: { id: string; name: string };
  members: EventStaffMember[];
}

export const INVITE_MAX_USES = 100;
export const INVITE_MAX_HOURS = 24 * 30;
export const INVITE_DEFAULT_HOURS = 24 * 7;
export const CreateInviteRequestSchema = z.object({
  role: z.enum(MEMBER_ROLES),
  /** Organizer invites always work once. */
  maxUses: z.number().int().min(1).max(INVITE_MAX_USES).default(1),
  ttlHours: z.number().int().min(1).max(INVITE_MAX_HOURS).default(INVITE_DEFAULT_HOURS),
});
export type CreateInviteRequest = z.input<typeof CreateInviteRequestSchema>;
export interface CreateInviteResponse {
  invite: OrgInvite;
  /** Shown once: only its hash is stored. */
  token: string;
}

export const InviteTokenRequestSchema = z.object({ token: z.string().regex(/^[a-f0-9]{64}$/) });
export type InviteTokenRequest = z.infer<typeof InviteTokenRequestSchema>;
export interface InvitePreview {
  orgName: string;
  role: MemberRole;
}
export interface AcceptInviteResponse {
  org: OrgSummary;
  /** Already a member: the role was left as it was and the invite was not used up. */
  alreadyMember: boolean;
}

export const ClaimEventRequestSchema = z.object({ orgId: z.string().max(64) });
export type ClaimEventRequest = z.infer<typeof ClaimEventRequestSchema>;

// ---- Admin ----
export interface AdminOrg {
  id: string;
  name: string;
  createdAt: number;
  members: number;
  organizers: number;
  events: number;
}
export interface AdminCreateOrgResponse {
  org: { id: string; name: string };
  /** One-use organizer invite. */
  invite: CreateInviteResponse;
}

/** Invite page. The token stays in the fragment, so it never reaches server logs. */
export const inviteUrl = (origin: string, token: string) => `${origin}/invite#t=${token}`;
