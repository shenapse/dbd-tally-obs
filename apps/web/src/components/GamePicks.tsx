import {
  gameMapName,
  killerPickChange,
  mapsForKiller,
  text,
  type EventConfig,
  type GamePickChange,
  type GamePicks as Picks,
  type Matchup,
  type PoolPick,
} from '@dto/core';
import { useI18n } from '../i18n';
import { byName } from '../lib/format';
import { useStream } from '../lib/streamContext';
import { Field } from './common';

/** Option value for a map typed as free text before pools existed. */
const TYPED = ':typed';

/** Which picks an event uses: those with a pool, or with a value left from before the pool changed. */
export const usedPicks = (config: EventConfig, g: Picks) => ({
  killer: config.killers.length > 0 || !!g.killerPick,
  map: config.maps.length > 0 || !!g.mapPick || !!g.map,
});

/** Killer and map of one game, saved as soon as they are chosen. For setup; the input console uses GamePickEditor. */
export function GamePicks({ m, game }: { m: Matchup; game: number }) {
  const { t } = useI18n();
  const s = useStream();
  const g = m.games[game];
  if (!g) return null;
  const { config } = s.state;
  const used = usedPicks(config, g);
  if (!used.killer && !used.map) return <p className="hint">{t('input.noPools')}</p>;

  const set = (change: GamePickChange) => void s.append([{ type: 'game.setPick', payload: { matchupId: m.id, game, ...change } }]);
  return <PickSelects picks={g} onKiller={(id) => set(killerPickChange(config, g, id))} onMap={(id) => set({ mapId: id })} />;
}

/**
 * Killer and map dropdowns, filled from the organizer's pools. The picked killer limits the maps to
 * the ones it may be played on. A value that is no longer selectable stays visible, marked.
 */
export function PickSelects({
  picks: g,
  onKiller,
  onMap,
  disabled,
  autoFocus,
}: {
  picks: Picks;
  onKiller: (id: string | null) => void;
  onMap: (id: string | null) => void;
  disabled?: boolean;
  /** Focus the first dropdown when it appears. */
  autoFocus?: boolean;
}) {
  const { t, lang } = useI18n();
  const { config } = useStream().state;
  const used = usedPicks(config, g);
  const maps = mapsForKiller(config, g.killerPick?.id);
  const stale = (pick: PoolPick | null, options: { id: string }[]) =>
    pick && !options.some((o) => o.id === pick.id) ? (
      <option value={pick.id} disabled>
        {t('input.notInPool', { name: text(pick.name, lang) })}
      </option>
    ) : null;

  return (
    <>
      {used.killer && (
        <Field label={t('input.killerPick')}>
          <select value={g.killerPick?.id ?? ''} disabled={disabled} autoFocus={autoFocus} onChange={(e) => onKiller(e.target.value || null)}>
            <option value="">{t('common.none')}</option>
            {stale(g.killerPick, config.killers)}
            {[...config.killers].sort(byName(lang)).map((k) => (
              <option key={k.id} value={k.id}>
                {text(k.name, lang)}
              </option>
            ))}
          </select>
        </Field>
      )}
      {used.map && (
        <Field label={t('input.map')}>
          <select
            value={g.mapPick?.id ?? (g.map ? TYPED : '')}
            disabled={disabled}
            autoFocus={autoFocus && !used.killer}
            onChange={(e) => onMap(e.target.value || null)}
          >
            <option value="">{t('common.none')}</option>
            {stale(g.mapPick, maps)}
            {!g.mapPick && g.map && (
              <option value={TYPED} disabled>
                {t('input.notInPool', { name: gameMapName(g, lang) })}
              </option>
            )}
            {[...maps].sort(byName(lang)).map((x) => (
              <option key={x.id} value={x.id}>
                {text(x.name, lang)}
              </option>
            ))}
          </select>
        </Field>
      )}
    </>
  );
}
