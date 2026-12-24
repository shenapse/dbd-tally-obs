import type {
  AcceptInviteResponse,
  AdminCreateOrgResponse,
  AdminOrg,
  AuthMeResponse,
  CreateInviteRequest,
  CreateInviteResponse,
  EventStaffResponse,
  GrantRole,
  InvitePreview,
  MemberRole,
  OrgDetail,
  OrgNameRequest,
  OrgSummary,
  AdminActivityResponse,
  AdminBulkRequest,
  AdminBulkResponse,
  DeleteEventRequest,
  DeleteEventResponse,
  ActorsResponse,
  ApiError as ApiErrorBody,
  AppendResponse,
  CasterPatchRequest,
  CasterResponse,
  CasterStepRequest,
  ClaimRequest,
  ClaimsResponse,
  CreateEventRequest,
  CreateEventResponse,
  CreateLinkRequest,
  CreateLinkResponse,
  EventInput,
  ExportFile,
  ImportRequest,
  LinkInfo,
  LogResponse,
  MeResponse,
  PrivateEventInfo,
  PrivateInfo,
  PrivateTeamInfo,
  DiscordSendRequest,
  DiscordSendResponse,
  DiscordStatus,
  PrivateMatchupInfo,
  RegistryEntry,
  RehearsalRequest,
  RehearsalResponse,
  SnapshotResponse,
} from '@dto/core';

/** Error thrown by every API call. `code` is the server's error code (or "network"). */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message?: string,
    public index?: number,
    /** Seconds to wait before retrying (HTTP 429 `Retry-After`). */
    public retryAfter?: number,
  ) {
    super(message ?? code);
  }
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** `Retry-After` as seconds (delta-seconds or HTTP date), or undefined. */
export function parseRetryAfter(v: string | null): number | undefined {
  if (!v) return undefined;
  const n = Number(v);
  if (Number.isFinite(n) && n >= 0) return Math.ceil(n);
  const d = Date.parse(v);
  return Number.isNaN(d) ? undefined : Math.max(0, Math.ceil((d - Date.now()) / 1000));
}

export async function request<T>(method: Method, path: string, token: string | null, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: {
        ...(token !== null ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw new ApiError(0, 'network', e instanceof Error ? e.message : String(e));
  }
  const text = await res.text();
  let data: unknown = undefined;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      /* non-JSON body */
    }
  }
  if (!res.ok) {
    const b = (data ?? {}) as Partial<ApiErrorBody>;
    const fallback =
      res.status === 401
        ? 'unauthorized'
        : res.status === 403
          ? 'forbidden'
          : res.status === 404
            ? 'not_found'
            : res.status === 410
              ? 'expired'
              : res.status === 429
                ? 'rate_limited'
                : `http_${res.status}`;
    throw new ApiError(res.status, b.error ?? fallback, b.message, b.index, res.status === 429 ? (parseRetryAfter(res.headers.get('Retry-After')) ?? 5) : undefined);
  }
  return data as T;
}

// ---- Login session (cookie) ----
const enc = encodeURIComponent;
const withSession = <T>(method: Method, path: string, body?: unknown) => request<T>(method, path, null, body);

export const accountApi = {
  me: () => withSession<AuthMeResponse>('GET', '/api/auth/me'),
  logout: () => withSession<{ ok: true }>('POST', '/api/auth/logout'),
  org: (id: string) => withSession<OrgDetail>('GET', `/api/orgs/${enc(id)}`),
  renameOrg: (id: string, name: string) => withSession<OrgSummary>('PATCH', `/api/orgs/${enc(id)}`, { name }),
  createEvent: (orgId: string, body: CreateEventRequest) => withSession<CreateEventResponse>('POST', `/api/orgs/${enc(orgId)}/events`, body),
  importEvent: (orgId: string, body: ImportRequest) => withSession<CreateEventResponse>('POST', `/api/orgs/${enc(orgId)}/import`, body),
  setMember: (orgId: string, userId: string, role: MemberRole) =>
    withSession<{ ok: true }>('PUT', `/api/orgs/${enc(orgId)}/members/${enc(userId)}`, { role }),
  removeMember: (orgId: string, userId: string) => withSession<{ ok: true }>('DELETE', `/api/orgs/${enc(orgId)}/members/${enc(userId)}`),
  createInvite: (orgId: string, body: CreateInviteRequest) => withSession<CreateInviteResponse>('POST', `/api/orgs/${enc(orgId)}/invites`, body),
  deleteInvite: (orgId: string, id: string) => withSession<{ ok: true }>('DELETE', `/api/orgs/${enc(orgId)}/invites/${enc(id)}`),
  previewInvite: (token: string) => withSession<InvitePreview>('POST', '/api/invites/preview', { token }),
  acceptInvite: (token: string) => withSession<AcceptInviteResponse>('POST', '/api/invites/accept', { token }),
};

// ---- Admin (login session of an admin) ----
export const adminApi = {
  listOrgs: () => withSession<{ orgs: AdminOrg[] }>('GET', '/api/admin/orgs'),
  createOrg: (body: OrgNameRequest) => withSession<AdminCreateOrgResponse>('POST', '/api/admin/orgs', body),
  /** Give an event without an organization to one. */
  assignOrg: (id: string, orgId: string) => withSession<{ ok: true }>('PUT', `/api/admin/events/${enc(id)}/org`, { orgId }),
  listEvents: () => withSession<{ events: RegistryEntry[] }>('GET', '/api/admin/events'),
  deleteEvent: (id: string) => withSession<DeleteEventResponse>('DELETE', `/api/admin/events/${enc(id)}`),
  restoreEvent: (id: string) => withSession<{ restored: string[] }>('POST', `/api/admin/events/${enc(id)}/restore`),
  purgeEvent: (id: string) => withSession<{ purged: string[] }>('POST', `/api/admin/events/${enc(id)}/purge`),
  bulk: (body: AdminBulkRequest) => withSession<AdminBulkResponse>('POST', '/api/admin/events/bulk', body),
  activity: (id: string, limit?: number) =>
    withSession<AdminActivityResponse>('GET', `/api/admin/events/${enc(id)}/activity${limit ? `?limit=${limit}` : ''}`),
};

// ---- Event-scoped API bound to one link token, or (null) to the login session ----
export function eventApi(eventId: string, token: string | null) {
  const base = `/api/e/${encodeURIComponent(eventId)}`;
  const r = <T>(method: Method, path: string, body?: unknown) => request<T>(method, base + path, token, body);
  return {
    me: () => r<MeResponse>('GET', '/me'),
    log: (after: number) => r<LogResponse>('GET', `/log?after=${after}`),
    snapshot: () => r<SnapshotResponse>('GET', '/snapshot'),
    append: (events: EventInput[]) => r<AppendResponse>('POST', '/events', { events }),
    claims: () => r<ClaimsResponse>('GET', '/claims'),
    claim: (body: ClaimRequest) => r<ClaimsResponse>('POST', '/claims', body),
    release: (matchupId: string) => r<ClaimsResponse>('DELETE', `/claims/${encodeURIComponent(matchupId)}`),
    links: () => r<{ links: LinkInfo[] }>('GET', '/links'),
    createLink: (body: CreateLinkRequest) => r<CreateLinkResponse>('POST', '/links', body),
    revokeLink: (id: string) => r<{ link: LinkInfo }>('POST', `/links/${encodeURIComponent(id)}/revoke`),
    reissueLink: (id: string) => r<CreateLinkResponse>('POST', `/links/${encodeURIComponent(id)}/reissue`),
    caster: () => r<CasterResponse>('GET', '/caster'),
    patchCaster: (body: CasterPatchRequest) => r<CasterResponse>('PATCH', '/caster', body),
    stepCaster: (body: CasterStepRequest) => r<CasterResponse>('POST', '/caster/step', body),
    /** Logged-in casters: a read-only token for OBS. Replaces the last one. */
    overlayToken: () => r<{ token: string }>('POST', '/caster/overlay-token'),
    staff: () => r<EventStaffResponse>('GET', '/staff'),
    setStaffRole: (userId: string, role: GrantRole | null) => r<EventStaffResponse>('PUT', `/staff/${encodeURIComponent(userId)}`, { role }),
    /** With the event's organizer link, while logged in: move the event into an organization. */
    claimOrg: (orgId: string) => r<{ ok: true }>('POST', '/claim-org', { orgId }),
    actors: () => r<ActorsResponse>('GET', '/actors'),
    exportFile: () => r<ExportFile>('GET', '/export'),
    rehearsal: (body: RehearsalRequest) => r<RehearsalResponse>('POST', '/rehearsal', body),
    /** Organizer: soft-delete the event (and its rehearsal copies). `name` must be the event's name. */
    deleteEvent: (name: string) => request<DeleteEventResponse>('DELETE', base, token, { name } satisfies DeleteEventRequest),
    /** Staff-only private notes (participant info). Never requested by caster/overlay pages. */
    privateInfo: () => r<PrivateInfo>('GET', '/private'),
    putPrivateEvent: (body: PrivateEventInfo) => r<PrivateInfo>('PUT', '/private/event', body),
    putPrivateMatchup: (matchupId: string, body: PrivateMatchupInfo) => r<PrivateInfo>('PUT', `/private/matchups/${encodeURIComponent(matchupId)}`, body),
    putPrivateTeam: (teamId: string, body: PrivateTeamInfo) => r<PrivateInfo>('PUT', `/private/teams/${encodeURIComponent(teamId)}`, body),
    /** Discord: the webhook URL is write-only (null disconnects). */
    putDiscordWebhook: (url: string | null) => r<DiscordStatus>('PUT', '/discord/webhook', { url }),
    discordSend: (body: DiscordSendRequest) => r<DiscordSendResponse>('POST', '/discord/send', body),
  };
}

export type EventApi = ReturnType<typeof eventApi>;
