import { z } from 'zod';
import { PENALTY_MAX } from './penalties';

// Zod schemas for every log event payload. The worker validates appends with
// these; clients may use them for form validation.

const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'invalid id');
/** Entity / link id: 1–64 of A–Z a–z 0–9 _ -. */
export const IdSchema = id;
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const url = z.string().url().max(2000);

export const I18nTextSchema = z.object({
  primary: z.string().trim().min(1).max(120),
  en: z.string().max(120).optional(),
  ja: z.string().max(120).optional(),
});

export const MetricDefSchema = z.object({
  id,
  label: I18nTextSchema,
  kind: z.enum(['count', 'time']),
  side: z.enum(['killer', 'survivor']),
  min: z.number().int().min(0),
  max: z.number().int().min(0).max(86_400_000),
  builtin: z.boolean().optional(),
});

export const POOL_MAX = 100;

export const MapDefSchema = z.object({ id, name: I18nTextSchema });

export const KillerDefSchema = z.object({
  id,
  name: I18nTextSchema,
  /** Omitted = any map. An empty list is rejected, as no map could ever be picked. */
  mapIds: z.array(id).min(1).max(POOL_MAX).optional(),
});

export const ThemeSchema = z.object({
  primary: color,
  accent: color,
  logoUrl: url.optional(),
});

/** Hook stage penalties have at most 2 decimals. */
const penaltyAmount = z.number().multipleOf(0.01).min(0).max(PENALTY_MAX);

export const HookPenaltySchema = z.object({ enabled: z.boolean(), unit: penaltyAmount.min(0.01) });

/** More than all built-in and custom metrics of an event. */
const WINNER_RULE_MAX = 24;
export const WinnerRuleSchema = z.object({
  order: z
    .array(id)
    .max(WINNER_RULE_MAX)
    .refine((o) => new Set(o).size === o.length, 'duplicate metric in winner rule'),
});

export const ConfigPatchSchema = z.object({
  name: I18nTextSchema.optional(),
  mode: z.enum(['1v4', '1v1']).optional(),
  customMetrics: z.array(MetricDefSchema).max(16).optional(),
  optionalMetrics: z.object({ deathHooks: z.boolean(), escapes: z.boolean() }).optional(),
  killers: z.array(KillerDefSchema).max(POOL_MAX).optional(),
  maps: z.array(MapDefSchema).max(POOL_MAX).optional(),
  pickerPlaysKillerFirst: z.boolean().optional(),
  hookPenalty: HookPenaltySchema.optional(),
  hookStatsCheck: z.boolean().optional(),
  unpoweredFullHooksCheck: z.boolean().optional(),
  winnerRule: WinnerRuleSchema.nullable().optional(),
  defaultBestOf: z.number().int().min(1).max(9).optional(),
  theme: ThemeSchema.optional(),
  sandbox: z.boolean().optional(),
});

export const TEXT_FORMATS_MAX = 20;
export const TEMPLATE_MAX = 2000;
const sep = z.string().max(40);
export const TextFormatLangSchema = z.object({
  full: z.string().max(TEMPLATE_MAX),
  short: z.string().max(TEMPLATE_MAX).optional(),
  statItem: z.string().max(200),
  statSep: sep,
  shortStatItem: z.string().max(200).optional(),
  shortStatSep: sep.optional(),
  playerSep: sep,
  gameItem: z.string().max(400),
  gameSep: sep,
});
export const TextFormatSchema = z
  .object({
    id,
    name: I18nTextSchema,
    level: z.enum(['half', 'game', 'matchup']),
    en: TextFormatLangSchema.optional(),
    ja: TextFormatLangSchema.optional(),
  })
  .refine((f) => f.en || f.ja, 'a text format needs at least one language');
export const TextFormatListSchema = z
  .array(TextFormatSchema)
  .max(TEXT_FORMATS_MAX)
  .refine((l) => new Set(l.map((f) => f.id)).size === l.length, 'duplicate text format id');

export const TeamSchema = z.object({
  id,
  name: I18nTextSchema,
  short: z.string().max(8),
  color,
  logoUrl: url.optional(),
  players: z.array(I18nTextSchema).max(16).optional(),
});

/** Omitted = inherited from the event; `winnerRule: null` = no rule in this stage. */
export const StageRulesSchema = z.object({
  optionalMetrics: z.object({ deathHooks: z.boolean().optional(), escapes: z.boolean().optional() }).optional(),
  hookStatsCheck: z.boolean().optional(),
  unpoweredFullHooksCheck: z.boolean().optional(),
  winnerRule: WinnerRuleSchema.nullable().optional(),
});

export const StageSchema = z.object({
  id,
  kind: z.enum(['groups', 'single_elim', 'double_elim', 'custom']),
  label: I18nTextSchema,
  order: z.number().int(),
  bestOf: z.number().int().min(1).max(9),
  rules: StageRulesSchema.optional(),
});

export const GroupSchema = z.object({
  id,
  stageId: id,
  label: I18nTextSchema,
  order: z.number().int(),
  teamIds: z.array(id).max(64),
});

export const SlotSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('team'), teamId: id.nullable() }),
  z.object({ kind: z.literal('from'), matchupId: id, take: z.enum(['winner', 'loser']) }),
]);

export const MatchupConfigSchema = z.object({
  id,
  stageId: id,
  groupId: id.optional(),
  context: I18nTextSchema.optional(),
  round: z.number().int().min(0).max(64).optional(),
  order: z.number().int().optional(),
  scheduledAt: z.string().max(40).optional(),
  bestOf: z.number().int().min(1).max(9),
  slotA: SlotSchema,
  slotB: SlotSchema,
});

export const HalfRefSchema = z.object({
  matchupId: id,
  game: z.number().int().min(0).max(8),
  half: z.union([z.literal(0), z.literal(1)]),
});

const ab = z.enum(['a', 'b']);

export const EventInputSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('config.set'), payload: ConfigPatchSchema }),
  z.object({ type: z.literal('team.upsert'), payload: TeamSchema }),
  z.object({ type: z.literal('team.remove'), payload: z.object({ id }) }),
  // Operators may save stages but not their rules, so rules are dropped here and only change through stage.setRules.
  z.object({ type: z.literal('stage.upsert'), payload: StageSchema.omit({ rules: true }) }),
  /** Replaces all overrides of a stage; null = back to the event's settings. Organizer only. */
  z.object({ type: z.literal('stage.setRules'), payload: z.object({ stageId: id, rules: StageRulesSchema.nullable() }) }),
  z.object({ type: z.literal('stage.remove'), payload: z.object({ id }) }),
  z.object({ type: z.literal('group.upsert'), payload: GroupSchema }),
  z.object({ type: z.literal('group.remove'), payload: z.object({ id }) }),
  z.object({ type: z.literal('matchup.upsert'), payload: MatchupConfigSchema }),
  z.object({ type: z.literal('matchup.remove'), payload: z.object({ id }) }),
  z.object({
    type: z.literal('slot.override'),
    payload: z.object({ matchupId: id, side: ab, teamId: id.nullable() }),
  }),
  z.object({ type: z.literal('half.setKiller'), payload: z.object({ ref: HalfRefSchema, killer: ab.nullable() }) }),
  z.object({
    type: z.literal('metric.inc'),
    payload: z.object({ ref: HalfRefSchema, metric: id, delta: z.number().int().min(-100).max(100) }),
  }),
  z.object({
    type: z.literal('metric.set'),
    payload: z.object({ ref: HalfRefSchema, metric: id, value: z.number().int().min(0).max(86_400_000) }),
  }),
  z.object({ type: z.literal('timer.start'), payload: z.object({ ref: HalfRefSchema, metric: id }) }),
  z.object({ type: z.literal('timer.stop'), payload: z.object({ ref: HalfRefSchema, metric: id }) }),
  z.object({
    // Hook stage penalties for rule violations, by the side that broke a rule in that half, as positive
    // amounts. Omitted = unchanged, 0 = none.
    type: z.literal('half.setPenalty'),
    payload: z
      .object({ ref: HalfRefSchema, killer: penaltyAmount.optional(), survivor: penaltyAmount.optional() })
      .refine((p) => p.killer !== undefined || p.survivor !== undefined, 'killer or survivor required'),
  }),
  z.object({
    // Staff lock a finished half: its stats, killer side and penalties can't change until it is unlocked.
    type: z.literal('half.setLock'),
    payload: z.object({ ref: HalfRefSchema, locked: z.boolean() }),
  }),
  z.object({
    // Pick the killer and/or map of a game from the organizer's pools, and which side picked the killer.
    // Omitted = unchanged, null = clear.
    type: z.literal('game.setPick'),
    payload: z
      .object({
        matchupId: id,
        game: z.number().int().min(0).max(8),
        killerId: id.nullable().optional(),
        mapId: id.nullable().optional(),
        pickedBy: ab.nullable().optional(),
      })
      .refine((p) => p.killerId !== undefined || p.mapId !== undefined || p.pickedBy !== undefined, 'killerId, mapId or pickedBy required'),
  }),
  z.object({
    // Free-text map. Kept for logs older than map pools; the UI only uses game.setPick.
    type: z.literal('game.setMap'),
    payload: z.object({ matchupId: id, game: z.number().int().min(0).max(8), map: z.string().max(80) }),
  }),
  z.object({
    type: z.literal('game.declareWinner'),
    payload: z.object({
      matchupId: id,
      game: z.number().int().min(0).max(8),
      winner: z.enum(['a', 'b', 'draw']).nullable(),
      // Staff saw that the set's stats don't add up, and declare anyway.
      confirmInconsistent: z.literal(true).optional(),
      // Staff saw that the event's winner rule gives another result, and declare anyway.
      confirmRuleMismatch: z.literal(true).optional(),
    }),
  }),
  z.object({ type: z.literal('matchup.declareWinner'), payload: z.object({ matchupId: id, winner: ab.nullable() }) }),
  z.object({
    type: z.literal('matchup.setLive'),
    payload: z.object({
      matchupId: id,
      live: z.object({ game: z.number().int().min(0).max(8), half: z.union([z.literal(0), z.literal(1)]) }).nullable(),
    }),
  }),
  z.object({
    type: z.literal('stage.declareResults'),
    payload: z.object({
      stageId: id,
      groupId: id.optional(),
      ranks: z.array(id).max(64).optional(),
      advancers: z.array(id).max(64).optional(),
    }),
  }),
  /** Stream-audience text formats; null = back to the built-in defaults. */
  z.object({ type: z.literal('texts.set'), payload: z.object({ formats: TextFormatListSchema.nullable() }) }),
  z.object({ type: z.literal('revoke'), payload: z.object({ seq: z.number().int().min(1) }) }),
]);

export type EventInput = z.infer<typeof EventInputSchema>;
export type EventType = EventInput['type'];
export type EventOf<T extends EventType> = Extract<EventInput, { type: T }>;

/** A persisted log entry. `seq` and `ts` are assigned by the server and are both monotonic. */
export type LogEntry = EventInput & {
  seq: number;
  /** Server time in ms since epoch. */
  ts: number;
  /** Link id of the author. */
  actor: string;
  /**
   * Delayed readers only: this entry was undone (by the revoke with this seq) before it was due
   * to be shown to the reader. Treat it as inactive while the reader's cursor < undoneBy; once that
   * revoke is visible, the normal revoke rules apply (so a later redo still works).
   */
  undoneBy?: number;
};

export const BATCH_MAX = 200;
export const EventBatchSchema = z.object({ events: z.array(EventInputSchema).min(1).max(BATCH_MAX) });
