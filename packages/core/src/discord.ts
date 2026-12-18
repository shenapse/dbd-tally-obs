// Discord delivery of participant matchup calls (issue #8).
//
// One participant channel per event, reached through a channel webhook. Mentions are per team
// (users and roles), kept in the private staff notes. The webhook URL is a secret: the server
// stores it outside the private notes and only ever returns its status (name, channel id).
//
// The generated texts are not rewritten for Discord: a message is the mention line of both teams,
// then the text exactly as staff send it. Mentions in the text itself never ping: the server
// sends an explicit allowed_mentions list (and none at all from a rehearsal copy).

import { z } from 'zod';
import type { PrivateInfo } from './api';
import { resolveSlot } from './selectors';
import type { TournamentState } from './types';

/** Discord's message length limit (characters). */
export const DISCORD_MAX_CHARS = 2000;
/** Mentions per team. */
export const DISCORD_MAX_MENTIONS = 25;
/** Prefix of messages sent from a rehearsal copy (which never pings). */
export const DISCORD_REHEARSAL_PREFIX = '[REHEARSAL]';

export const SnowflakeSchema = z.string().regex(/^\d{15,21}$/);

export const DiscordMentionSchema = z.object({ kind: z.enum(['user', 'role']), id: SnowflakeSchema }).strict();
export type DiscordMention = z.infer<typeof DiscordMentionSchema>;

export const PrivateTeamInfoSchema = z
  .object({ mentions: z.array(DiscordMentionSchema).max(DISCORD_MAX_MENTIONS) })
  .strict();
export type PrivateTeamInfo = z.infer<typeof PrivateTeamInfoSchema>;

/** Channel webhook URLs as Discord hands them out (any official host). */
export const DISCORD_WEBHOOK_RE =
  /^https:\/\/(?:(?:ptb|canary)\.)?(?:discord\.com|discordapp\.com)\/api(?:\/v\d+)?\/webhooks\/(\d{15,21})\/([A-Za-z0-9_-]{20,200})$/;

export const DiscordWebhookRequestSchema = z
  .object({ url: z.string().trim().regex(DISCORD_WEBHOOK_RE).nullable() })
  .strict();
export interface DiscordWebhookRequest {
  /** null disconnects. */
  url: string | null;
}

/** One successful send (kept by the server; never part of the event log or exports). */
export interface DiscordSend {
  id: string;
  ts: number;
  /** Link id of the sender (see /actors). */
  actor: string;
  matchupId: string;
  callKey: string;
  /** Text name at send time, for the record. */
  label: string;
  messageId?: string;
  /** Sent from a rehearsal copy (no pings). */
  rehearsal?: boolean;
}

/** Staff-visible Discord status. Never includes the webhook URL. */
export interface DiscordStatus {
  connected: boolean;
  /** Webhook name and channel as Discord reported them when it was connected. */
  webhookName?: string;
  channelId?: string;
  /** Most recent first. */
  sends: DiscordSend[];
}

export const DiscordSendRequestSchema = z
  .object({
    matchupId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    callKey: z.string().regex(/^[A-Za-z0-9_:.-]{1,120}$/),
    label: z.string().trim().max(200),
    content: z.string().min(1).max(DISCORD_MAX_CHARS),
    /** Required to send a call that was already sent. */
    resend: z.boolean().optional(),
  })
  .strict();
export type DiscordSendRequest = z.infer<typeof DiscordSendRequestSchema>;

export interface DiscordSendResponse {
  send: DiscordSend;
  status: DiscordStatus;
}

/** Error codes of POST /discord/send and PUT /discord/webhook. */
export const DISCORD_ERRORS = {
  notConnected: 'discord_not_connected',
  alreadySent: 'already_sent',
  inProgress: 'send_in_progress',
  tooLong: 'too_long',
  /** Discord rate limit longer than the server waits: retry after `retryAfterMs`. */
  rateLimited: 'discord_rate_limited',
  /** Discord answered with an error (`discordStatus`). */
  failed: 'discord_error',
  invalidWebhook: 'invalid_webhook',
} as const;

// ---------------- helpers shared by the server and the web app ----------------

export const mentionString = (m: DiscordMention): string => (m.kind === 'role' ? `<@&${m.id}>` : `<@${m.id}>`);

/**
 * Parse pasted mentions: `<@123>`, `<@!123>` (users), `<@&123>` (roles), and bare IDs (as
 * `bareKind`). Separators are free. Returns the mentions in order, deduplicated, and the pieces
 * that were not understood.
 */
export function parseMentions(src: string, bareKind: DiscordMention['kind']): { mentions: DiscordMention[]; invalid: string[] } {
  const mentions: DiscordMention[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  const add = (m: DiscordMention) => {
    const k = `${m.kind}:${m.id}`;
    if (!seen.has(k)) {
      seen.add(k);
      mentions.push(m);
    }
  };
  const re = /<@(!|&)?(\d+)>|(\d+)|(\S+)/g;
  for (const hit of src.matchAll(re)) {
    const [whole, flag, tagged, bare, other] = hit;
    const id = tagged ?? bare;
    if (id && SnowflakeSchema.safeParse(id).success) add({ kind: flag === '&' ? 'role' : tagged ? 'user' : bareKind, id });
    else if (other !== undefined && /^[,;|、，]+$/.test(other)) continue;
    else invalid.push(whole);
  }
  return { mentions, invalid };
}

/**
 * Identifies "the same call": one text format rendered for one picked scope of a matchup (any
 * language). The scope is the one picked, not the format's level: a matchup-level text still
 * reads the picked set/half (e.g. the built-in matchup call says "Set 1 · 2nd half").
 */
export function discordCallKey(formatId: string, game: number | null, half: 0 | 1 | null): string {
  const id = formatId.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 64) || 'text';
  if (game === null) return id;
  if (half === null) return `${id}:g${game}`;
  return `${id}:g${game}:h${half}`;
}

export interface DiscordTeamPing {
  teamId: string;
  mentions: DiscordMention[];
}

export interface DiscordPings {
  /** Both sides in matchup order; a side with no team yet (TBD) is left out. */
  teams: DiscordTeamPing[];
  users: string[];
  roles: string[];
  /** The mention line put above the text ('' when nobody is pinged). */
  line: string;
}

/** Who a call for this matchup pings: the mentions of both teams, deduplicated. */
export function discordPings(state: TournamentState, priv: Pick<PrivateInfo, 'teams'> | null | undefined, matchupId: string): DiscordPings {
  const m = state.matchups[matchupId];
  const teams: DiscordTeamPing[] = [];
  const users: string[] = [];
  const roles: string[] = [];
  const parts: string[] = [];
  if (m) {
    const ids = [resolveSlot(state, m, 'a'), resolveSlot(state, m, 'b')];
    for (const teamId of ids) {
      if (!teamId || teams.some((t) => t.teamId === teamId)) continue;
      const mentions = priv?.teams?.[teamId]?.mentions ?? [];
      teams.push({ teamId, mentions });
      for (const x of mentions) {
        const list = x.kind === 'role' ? roles : users;
        if (list.includes(x.id)) continue;
        list.push(x.id);
        parts.push(mentionString(x));
      }
    }
  }
  return { teams, users, roles, line: parts.join(' ') };
}

/** The exact message content sent to Discord. */
export function discordMessage(pings: Pick<DiscordPings, 'line'>, content: string, rehearsal = false): string {
  const head = [rehearsal ? DISCORD_REHEARSAL_PREFIX : '', pings.line].filter(Boolean).join(' ');
  return head ? `${head}\n${content}` : content;
}

/** Characters left for the text itself once the mention line (and rehearsal prefix) is added. */
export function discordRoom(pings: Pick<DiscordPings, 'line'>, rehearsal = false): number {
  return DISCORD_MAX_CHARS - [...discordMessage(pings, '', rehearsal)].length;
}
