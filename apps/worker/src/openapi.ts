// Hand-written OpenAPI 3.1 description of the read API for external collaborators (api-role keys),
// served at GET /api/openapi.json. Event payload schemas are generated from the core zod schemas.

import { DEFAULT_CASTER_DELAY_MS, EventInputSchema, LogEntrySchema, MAX_DELAY_MS, ROLES } from '@dto/core';
import { z } from 'zod';
import { WS_CHUNK as WS_CHUNK_ENTRIES } from './eventRoom';

type Json = Record<string, unknown>;

/** JSON Schema (draft 2020-12, as used by OpenAPI 3.1) of a zod schema, or a loose fallback. */
function jsonSchema(schema: z.ZodType, fallback: Json): Json {
  try {
    const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { unrepresentable: 'any', io: 'output' }) as Json;
    return rest;
  } catch {
    return fallback;
  }
}

const errorResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } },
});

const eventIdParam = {
  name: 'eventId',
  in: 'path',
  required: true,
  description: 'Event id (32 lowercase hex characters).',
  schema: { type: 'string', pattern: '^[a-f0-9]{32}$' },
};

const delayParam = {
  name: 'delay',
  in: 'query',
  required: false,
  description:
    'api keys only: requested delay in ms. It can only lengthen the key\'s minimum delay; a smaller value is ' +
    `raised to the minimum. Capped at ${MAX_DELAY_MS} ms. Ignored for staff links.`,
  schema: { type: 'integer', minimum: 0 },
};

const commonErrors = {
  '401': errorResponse('Missing, malformed, revoked or unknown token (`unauthorized`).'),
  '404': errorResponse('Unknown event (`unknown_event`) or route (`not_found`).'),
  '410': errorResponse('The event is gone: a rehearsal (sandbox) copy that expired (`expired`), or an event deleted by the admin or the organizer (`deleted`).'),
  '429': errorResponse('Too many failed authentications from this IP (`rate_limited`); see `Retry-After`.'),
};

const staffOp = (summary: string, method = 'get') => ({
  [method]: {
    tags: ['staff (internal)'],
    summary,
    description: 'Used by the web app. Not intended for external consumers; may change without notice.',
    security: [{ linkToken: [] }],
    parameters: [eventIdParam],
    responses: { '200': { description: 'OK' }, ...commonErrors, '403': errorResponse('Role not allowed (`forbidden`).') },
  },
});

let cached: Json | null = null;

export function openApiDocument(): Json {
  if (cached) return cached;
  const entry = jsonSchema(LogEntrySchema, { type: 'object' });
  const input = jsonSchema(EventInputSchema, { type: 'object' });

  cached = {
    openapi: '3.1.0',
    info: {
      title: 'dbd-tally-obs read API',
      version: '1',
      description: [
        'Read-only access to a Dead by Daylight tournament event: its append-only event log and the',
        'tournament state reduced from it. Each event is independent; ask the organizer for an **API key**',
        '(a link token with role `api`).',
        '',
        '## Authentication',
        'Send the key as `Authorization: Bearer <token>` (64 lowercase hex chars). Tokens can be revoked or',
        'reissued by the organizer at any time; a revoked token gets `401 unauthorized`.',
        '',
        '## Delay',
        'Every API key has a **minimum delay** set by the organizer (default ' +
          `${DEFAULT_CASTER_DELAY_MS} ms). Responses never contain log entries whose server timestamp \`ts\` is newer`,
        'than `now − delay`. `?delay=<ms>` may only make the delay **longer**, never shorter. The delayed view',
        'is always a prefix of the log: `cursor` is the last visible `seq`.',
        '',
        'Mistakes undone within your delay window are pre-hidden: such entries carry `undoneBy` (the seq of',
        'the revoke that undid them). Treat an entry with `undoneBy` as inactive while your cursor is below',
        '`undoneBy`; once that revoke is visible the normal revoke rules apply (so a later redo still works).',
        '',
        '## Event log',
        'Entries are `{seq, ts, actor, type, payload}`. `seq` starts at 1 and is contiguous; `seq` and `ts`',
        '(server ms) are both monotonic. `actor` is an opaque link id. A `revoke {seq}` entry disables its target;',
        'revoking a revoke re-enables the original (redo). Reduce the log in order to get the state (the',
        'reference reducer is `reduce()` in `packages/core`), or just fetch `/snapshot`.',
        '',
        '## Incremental fetch',
        'Call `/log?after=<your cursor>` and append the returned entries. When `reset` is true, the response',
        'holds the full visible log and replaces everything you hold (e.g. `after` was beyond what you may see,',
        'or your delay changed).',
        '',
        '## Errors',
        'Errors are JSON `{error, message?, index?}` with a stable machine-readable `error` code, e.g.',
        '`unauthorized` (401), `forbidden` (403), `unknown_event` / `not_found` (404), `expired` (410),',
        '`invalid_delay` (400), `rate_limited` (429, with `Retry-After` in seconds).',
        '',
        '## Rate limits',
        'Repeated failed authentication (401) from one IP is answered with `429 rate_limited` for a while.',
        'Poll `/log?after=<cursor>` at a modest rate (e.g. every 1–5 s), or use the WebSocket.',
        '',
        '## CORS',
        'GET requests on `/api/e/*` and this document are allowed from any origin.',
      ].join('\n'),
    },
    servers: [{ url: '/', description: 'This instance' }],
    tags: [
      { name: 'read', description: 'Read API for api keys (and any other link).' },
      { name: 'staff (internal)', description: 'Endpoints used by the web app; listed for reference only.' },
    ],
    security: [{ linkToken: [] }],
    paths: {
      '/api/e/{eventId}/me': {
        get: {
          tags: ['read'],
          summary: 'Who am I',
          parameters: [eventIdParam],
          responses: {
            '200': {
              description: 'The link this token belongs to.',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/MeResponse' } } },
            },
            ...commonErrors,
          },
        },
      },
      '/api/e/{eventId}/log': {
        get: {
          tags: ['read'],
          summary: 'Event log (incremental)',
          description: 'Entries with `after < seq ≤ cursor`, where `cursor` is the last seq visible after the delay.',
          parameters: [
            eventIdParam,
            {
              name: 'after',
              in: 'query',
              required: false,
              description: 'Your current cursor (default 0 = from the start).',
              schema: { type: 'integer', minimum: 0 },
            },
            delayParam,
          ],
          responses: {
            '200': {
              description: 'Log slice.',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/LogResponse' } } },
            },
            '400': errorResponse('Invalid `delay` (`invalid_delay`).'),
            ...commonErrors,
          },
        },
      },
      '/api/e/{eventId}/snapshot': {
        get: {
          tags: ['read'],
          summary: 'Reduced tournament state at your cursor',
          parameters: [eventIdParam, delayParam],
          responses: {
            '200': {
              description: 'State after applying every visible entry.',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/SnapshotResponse' } } },
            },
            '400': errorResponse('Invalid `delay` (`invalid_delay`).'),
            ...commonErrors,
          },
        },
      },
      '/api/e/{eventId}/overlay': {
        get: {
          tags: ['read'],
          summary: 'Ready-to-show data for custom overlays',
          description:
            'Names in one language, scores, resolved bracket slots, and metric values with penalties. With a caster\'s token (use the read-only one ' +
            'in the HTML template from the caster page) it follows the caster: matchup, scene, language, delay and hold. An API key must name a `matchup`; ' +
            'ids are in `matchups`. For live updates use the WebSocket with `"view":"overlay"`.',
          parameters: [
            eventIdParam,
            { name: 'lang', in: 'query', required: false, description: 'Default: the caster\'s, else `en`.', schema: { type: 'string', enum: ['en', 'ja'] } },
            { name: 'matchup', in: 'query', required: false, description: 'Matchup id. Default: the caster\'s.', schema: { type: 'string' } },
            {
              name: 'focus',
              in: 'query',
              required: false,
              description: 'Stage or group id for `groups` and `stage`. Default: the caster\'s, else those of the matchup.',
              schema: { type: 'string' },
            },
            delayParam,
          ],
          responses: {
            '200': {
              description: 'What an overlay should show now.',
              content: { 'application/json': { schema: { $ref: '#/components/schemas/OverlayData' } } },
            },
            '400': errorResponse('Invalid parameter (`invalid_request`, `invalid_delay`).'),
            ...commonErrors,
          },
        },
      },
      '/api/e/{eventId}/ws': {
        get: {
          tags: ['read'],
          summary: 'WebSocket stream',
          description: [
            'Upgrade with `Upgrade: websocket`. Browsers cannot set headers on WebSockets, so this endpoint takes',
            'no Authorization header: authenticate with the **first message** within 10 s:',
            '',
            '```json',
            '{"type":"auth","token":"<token>","after":0}',
            '```',
            '',
            '`after` is your current cursor (as for `/log`). Server messages (JSON text frames):',
            '',
            '- `{"type":"welcome","me":MeResponse,"serverNow":ms}`',
            '- `{"type":"log", ...LogResponse}`: initial catch-up, then a push whenever entries cross your delay',
            `  horizon. Large catch-ups are split into chunks of ${WS_CHUNK_ENTRIES} entries (only the first may have`,
            '  `reset: true`; each chunk\'s `cursor` is its last seq).',
            '- `{"type":"error","error":code}`: e.g. `unauthorized`, `auth_timeout`, `revoked`, `reissued`, `expired`;',
            '  the socket is then closed (4000 auth timeout, 4001 unauthorized/revoked/reissued, 4010 expired).',
            '- `{"type":"pong"}` in reply to `{"type":"ping"}` (send one every ~30 s to keep proxies happy).',
            '',
            'For custom overlays, authenticate with `"view":"overlay"` instead of `after`, plus optional `lang`, `matchup` and `focus`:',
            '',
            '```json',
            '{"type":"auth","token":"<token>","view":"overlay","lang":"ja"}',
            '```',
            '',
            'The socket then sends `{"type":"overlay", ...OverlayData}` (always complete) after `welcome` and on every change,',
            'including what the caster selects, and no `log` messages.',
            '',
            'For api keys the socket uses the key\'s minimum delay.',
          ].join('\n'),
          security: [],
          parameters: [eventIdParam],
          responses: {
            '101': { description: 'Switching protocols.' },
            '426': errorResponse('Not a WebSocket upgrade (`upgrade_required`).'),
            '404': commonErrors['404'],
            '410': commonErrors['410'],
          },
        },
      },
      '/api/e/{eventId}/events': {
        post: {
          ...staffOp('Append events (staff)').get,
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['events'],
                  properties: { events: { type: 'array', items: { $ref: '#/components/schemas/EventInput' } } },
                },
              },
            },
          },
        },
      },
      '/api/e/{eventId}/claims': staffOp('Matchup input claims (staff)'),
      '/api/e/{eventId}/actors': staffOp('Link id → role/label for history (staff)'),
      '/api/e/{eventId}/links': staffOp('Role links (organizer)'),
      '/api/e/{eventId}/caster': staffOp('Caster control state (caster)'),
      '/api/e/{eventId}/export': staffOp('Export the event as JSON (organizer)'),
      '/api/e/{eventId}/rehearsal': staffOp('Create a rehearsal (sandbox) copy (organizer)', 'post'),
    },
    components: {
      securitySchemes: {
        linkToken: {
          type: 'http',
          scheme: 'bearer',
          description: `A link token (64 hex chars). Roles: ${ROLES.join(', ')}. External consumers use role \`api\`.`,
        },
      },
      schemas: {
        ApiError: {
          type: 'object',
          required: ['error'],
          properties: {
            error: { type: 'string', description: 'Machine-readable error code.' },
            message: { type: 'string' },
            index: { type: 'integer', description: 'Index of the failing item in a batch.' },
          },
        },
        MeResponse: {
          type: 'object',
          required: ['eventId', 'linkId', 'role', 'label'],
          properties: {
            eventId: { type: 'string' },
            linkId: { type: 'string' },
            role: { type: 'string', enum: [...ROLES] },
            label: { type: 'string' },
            expiresAt: {
              type: ['integer', 'null'],
              description: 'Rehearsal (sandbox) events: ms epoch after which the event is gone (`410 expired`). Null otherwise.',
            },
          },
        },
        EventInput: input,
        LogEntry: {
          allOf: [
            entry,
            {
              type: 'object',
              properties: {
                undoneBy: {
                  type: 'integer',
                  description:
                    'Delayed readers only: the seq of the revoke that undid this entry within the reader\'s delay window.',
                },
              },
            },
          ],
        },
        LogResponse: {
          type: 'object',
          required: ['reset', 'entries', 'cursor'],
          properties: {
            reset: { type: 'boolean', description: 'True: `entries` replace everything the client holds.' },
            entries: { type: 'array', items: { $ref: '#/components/schemas/LogEntry' } },
            cursor: { type: 'integer', description: 'Last seq visible to this reader.' },
            horizon: { type: 'integer', description: 'Seq allowed by the delay alone (delayed readers).' },
            ahead: { type: 'boolean', description: 'Always false for api keys.' },
            serverNow: { type: 'integer', description: 'Server clock (ms) when the response was produced.' },
          },
        },
        SnapshotResponse: {
          type: 'object',
          required: ['state', 'cursor'],
          properties: {
            state: { $ref: '#/components/schemas/TournamentState' },
            cursor: { type: 'integer' },
            ahead: { type: 'boolean' },
          },
        },
        OverlayData: {
          type: 'object',
          description: 'TypeScript type `OverlayData` in packages/core/src/overlayData.ts. Sides are `a` and `b`; numbers of sets and halves start at 1.',
          required: ['cursor', 'viewTs', 'delayMs', 'lang', 'caster', 'event', 'matchup', 'stage', 'groups', 'matchups'],
          properties: {
            cursor: { type: 'integer', description: 'Last log entry contained in this data.' },
            viewTs: { type: 'integer', description: 'Stream time (server ms) the values are computed for.' },
            delayMs: { type: 'integer' },
            lang: { type: 'string', enum: ['en', 'ja'] },
            caster: {
              type: ['object', 'null'],
              description:
                '`{scene: scoreboard|gameResult|matchupFinal|groupTable|bracket, visible, hold, layout: {anchor, offsetX, offsetY, scale}}`; null for API keys. ' +
                'Hide your overlay while `visible` is false.',
            },
            event: { type: 'object', description: '`{name, mode, rehearsal, primary, accent, logoUrl}` (`primary`/`accent`: theme colors).' },
            matchup: {
              type: ['object', 'null'],
              description:
                '`{id, context, bestOf, metrics, a, b, winner, current: {game, half, marked}, games}`. `a`/`b`: `{id, name, short, color, logoUrl, players, score, role: killer|survivor|null, metrics}` ' +
                '(`metrics` of a side: in the current half; `id` and `name` are null while the slot is undecided). ' +
                '`games`: `{number, killer, map, pickedBy, winner: a|b|draw|null, halves: [{number, killer: a|b|null, a: Metric[], b: Metric[]}, …]}`. ' +
                'Metric: `{id, label, kind: count|time, value, max, ticking, penalty}`; times are in ms, penalties are already in `value`. ' +
                'While `ticking`, add the time since the message arrived, up to `max`. ' +
                '`metrics` of the matchup: `{id, label, kind, max}` of every metric in use, which can differ per stage.',
            },
            stage: { type: ['object', 'null'], description: '`{id, kind, label}` of the stage in focus.' },
            groups: {
              type: 'array',
              items: { type: 'object' },
              description: 'Tables of the groups in focus: `{id, label, metrics: [{id, label, kind, max}], rows: [{id, name, short, color, logoUrl, rank, advances, played, wins, losses, totals: Metric[]}]}`. `totals` follow the order of `metrics`; a `value` of null means the metric is off in the stages of the team\'s matchups.',
            },
            matchups: {
              type: 'array',
              items: { type: 'object' },
              description: 'All matchups: `{id, stageId, groupId, round, context, a, b, winner}`; `a`/`b`: `{id, name, short, color, logoUrl, score}`.',
            },
          },
        },
        I18nText: {
          type: 'object',
          required: ['primary'],
          properties: { primary: { type: 'string' }, en: { type: 'string' }, ja: { type: 'string' } },
          description: 'Display text; pick `en`/`ja`, falling back to `primary`.',
        },
        TournamentState: {
          type: 'object',
          description:
            'The state reduced from the visible log (TypeScript type `TournamentState` in packages/core/src/types.ts). ' +
            'The tool never decides winners: `declaredWinner` fields and `results` are staff declarations.',
          required: ['config', 'audienceFormats', 'teams', 'stages', 'groups', 'matchups', 'results', 'cursor', 'cursorTs'],
          properties: {
            config: {
              type: 'object',
              description:
                'Event config: `name` (I18nText), `mode` (`1v4`|`1v1`), `customMetrics`, ' +
                '`optionalMetrics` ({deathHooks, escapes}: 1v4 built-in metrics that are off by default; values of a metric that is off stay in `values` but don\'t count), `killers` ({id, name, mapIds?}[]; no `mapIds` = any map), ' +
                '`maps` ({id, name}[]), `pickerPlaysKillerFirst` (rule: the team that picks the killer plays it in the 1st half), ' +
                '`hookPenalty` ({enabled, unit}; optional rule-violation penalties, 1v4 only), ' +
                '`hookStatsCheck` (1v4: hook stages come only from hooks, so they are also checked against the number of hooked survivors, e.g. ceil(hookStages / 3) <= freshHooks), ' +
                '`unpoweredFullHooksCheck` (1v4: a finished half with fewer than 5 gens needs 12 hook stages), ' +
                '`winnerRule` ({order: metricId[]} or null; 1v4: the first count metric that differs gives the set winner by rule, the larger number wins). ' +
                'A set winner over stats that can\'t happen together (`inconsistent_stats`) or against the winner rule (`winner_rule_mismatch`) is accepted only after staff confirm it. ' +
                'A stage can override `optionalMetrics`, `hookStatsCheck`, `unpoweredFullHooksCheck` and `winnerRule` for its matchups (see `stages[].rules`). ' +
                '`defaultBestOf`, `theme`, `sandbox` (rehearsal copy).',
            },
            audienceFormats: {
              type: ['array', 'null'],
              items: { type: 'object' },
              description:
                'Stream-audience text formats set with `texts.set` (null = built-in defaults): `{id, name, level: matchup|game|half, en?, ja?}`, ' +
                'each language `{full, short?, statItem, statSep, shortStatItem?, shortStatSep?, playerSep, gameItem, gameSep}` (templates with `{placeholders}` and `[[optional parts]]`).',
            },
            teams: {
              type: 'object',
              additionalProperties: { type: 'object' },
              description: 'Team id → `{id, name, short, color, logoUrl?, players?}`.',
            },
            stages: {
              type: 'object',
              additionalProperties: { type: 'object' },
              description: 'Stage id → `{id, kind: groups|single_elim|double_elim|custom, label, order, bestOf, rules?}`. ' +
                '`rules` overrides 1v4 event settings in this stage: `{optionalMetrics?: {deathHooks?, escapes?}, hookStatsCheck?, unpoweredFullHooksCheck?, winnerRule?}`. ' +
                'An absent field is inherited from `config`; `winnerRule: null` means no rule in this stage. Set with `stage.setRules` (organizer only).',
            },
            groups: {
              type: 'object',
              additionalProperties: { type: 'object' },
              description: 'Group id → `{id, stageId, label, order, teamIds}`.',
            },
            matchups: {
              type: 'object',
              additionalProperties: { type: 'object' },
              description:
                'Matchup id → `{id, stageId, groupId?, context?, round?, order?, scheduledAt?, bestOf, slotA, slotB, overrides, ' +
                'games: [{map, killerPick: {id, name}|null, mapPick: {id, name}|null, pickedBy: a|b|null, halves: [{killer: a|b|null, values: {metricId: number}, timers: {metricId: startTs}, penalties?: {killer?: number, survivor?: number}}, …], declaredWinner}], ' +
                'declaredWinner, live}`. Slots are `{kind:"team",teamId}` or `{kind:"from",matchupId,take:"winner"|"loser"}`; ' +
                '`pickedBy` is the side that picked the killer character, `halves[].killer` the side playing killer (often chosen before the set). ' +
                '`penalties` are positive hook stage penalties per side and are not included in `values`: while `config.hookPenalty.enabled`, ' +
                'the hook stages that count are `values.hookStages − penalties.killer + penalties.survivor` (may be below 0 or above the max). ' +
                'A running timer\'s value is `values[id] + (cursorTs-or-now − timers[id])`.',
            },
            results: {
              type: 'object',
              additionalProperties: { type: 'object' },
              description: 'Group id (or stage id) → declared `{ranks?, advancers?}` (team ids).',
            },
            cursor: { type: 'integer', description: 'Seq of the last applied entry.' },
            cursorTs: { type: 'integer', description: 'ts (ms) of the last applied entry.' },
          },
        },
      },
    },
  };
  return cached;
}
