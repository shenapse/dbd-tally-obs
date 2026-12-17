import { gameMapName, killerPickChange, mapsForKiller, text, type GamePickChange, type Matchup, type PoolPick } from '@dto/core';
import { useI18n } from '../i18n';
import { byName } from '../lib/format';
import { useStream } from '../lib/streamContext';
import { Field } from './common';

/** Option value for a map typed as free text before pools existed. */
const TYPED = ':typed';

/**
 * Killer and map of one game, chosen from the organizer's pools. Choosing a killer limits the maps to
 * the ones it may be played on. A current value that is no longer selectable stays visible, marked.
 */
export function GamePicks({ m, game, disabled }: { m: Matchup; game: number; disabled?: boolean }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const g = m.games[game];
  if (!g) return null;
  const { config } = s.state;
  const showKiller = config.killers.length > 0 || !!g.killerPick;
  const showMap = config.maps.length > 0 || !!g.mapPick || !!g.map;
  if (!showKiller && !showMap) return <p className="hint">{t('input.noPools')}</p>;

  const set = (change: GamePickChange) => s.append([{ type: 'game.setPick', payload: { matchupId: m.id, game, ...change } }]);
  const maps = mapsForKiller(config, g.killerPick?.id);
  const stale = (pick: PoolPick | null, options: { id: string }[]) =>
    pick && !options.some((o) => o.id === pick.id) ? (
      <option value={pick.id} disabled>
        {t('input.notInPool', { name: text(pick.name, lang) })}
      </option>
    ) : null;

  return (
    <>
      {showKiller && (
        <Field label={t('input.killerPick')}>
          <select
            value={g.killerPick?.id ?? ''}
            disabled={disabled}
            onChange={(e) => void set(killerPickChange(config, g, e.target.value || null))}
          >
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
      {showMap && (
        <Field label={t('input.map')}>
          <select
            value={g.mapPick?.id ?? (g.map ? TYPED : '')}
            disabled={disabled}
            onChange={(e) => void set({ mapId: e.target.value || null })}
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
