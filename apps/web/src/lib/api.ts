import type {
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

export async function request<T>(method: Method, path: string, token: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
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

// ---- Admin ----
export const adminApi = {
  listEvents: (key: string) => request<{ events: RegistryEntry[] }>('GET', '/api/admin/events', key),
  createEvent: (key: string, body: CreateEventRequest) => request<CreateEventResponse>('POST', '/api/admin/events', key, body),
  importEvent: (key: string, body: ImportRequest) => request<CreateEventResponse>('POST', '/api/admin/import', key, body),
  deleteEvent: (key: string, id: string) => request<DeleteEventResponse>('DELETE', `/api/admin/events/${encodeURIComponent(id)}`, key),
  restoreEvent: (key: string, id: string) =>
    request<{ restored: string[] }>('POST', `/api/admin/events/${encodeURIComponent(id)}/restore`, key),
  purgeEvent: (key: string, id: string) => request<{ purged: string[] }>('POST', `/api/admin/events/${encodeURIComponent(id)}/purge`, key),
  /** A new extra organizer link for the event (existing links cannot be shown again: tokens are stored hashed). */
  organizerLink: (key: string, id: string) =>
    request<CreateLinkResponse>('POST', `/api/admin/events/${encodeURIComponent(id)}/organizer-link`, key),
  bulk: (key: string, body: AdminBulkRequest) => request<AdminBulkResponse>('POST', '/api/admin/events/bulk', key, body),
  activity: (key: string, id: string, limit?: number) =>
    request<AdminActivityResponse>('GET', `/api/admin/events/${encodeURIComponent(id)}/activity${limit ? `?limit=${limit}` : ''}`, key),
};

// ---- Event-scoped API bound to one link token ----
export function eventApi(eventId: string, token: string) {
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
