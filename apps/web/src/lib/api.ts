import type {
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
  ) {
    super(message ?? code);
  }
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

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
      res.status === 401 ? 'unauthorized' : res.status === 403 ? 'forbidden' : res.status === 404 ? 'not_found' : res.status === 410 ? 'expired' : `http_${res.status}`;
    throw new ApiError(res.status, b.error ?? fallback, b.message, b.index);
  }
  return data as T;
}

// ---- Admin ----
export const adminApi = {
  listEvents: (key: string) => request<{ events: RegistryEntry[] }>('GET', '/api/admin/events', key),
  createEvent: (key: string, body: CreateEventRequest) => request<CreateEventResponse>('POST', '/api/admin/events', key, body),
  importEvent: (key: string, body: ImportRequest) => request<CreateEventResponse>('POST', '/api/admin/import', key, body),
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
  };
}

export type EventApi = ReturnType<typeof eventApi>;
