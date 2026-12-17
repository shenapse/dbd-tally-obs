import { text, type MapDef } from '@dto/core';
import { useI18n } from '../i18n';
import { groupByRealm, realmStyle } from '../lib/realms';

/** Maps as on/off buttons, boxed by realm; each box is outlined in the realm's color. */
export function RealmPicker({ maps, isOn, onToggle }: { maps: readonly MapDef[]; isOn: (id: string) => boolean; onToggle: (id: string) => void }) {
  const { t, lang } = useI18n();
  return (
    <div className="realm-boxes">
      {groupByRealm(maps, lang).map(({ realm, maps: ms }) => {
        const name = realm ? text(realm.name, lang) : t('pools.otherMaps');
        return (
          <div key={realm?.id ?? ''} className="realm-outline realm-box" role="group" aria-label={name} style={realmStyle(realm)}>
            <div className="realm-name">{name}</div>
            <div className="map-list">
              {ms.map((m) => {
                const on = isOn(m.id);
                return (
                  <button key={m.id} type="button" className={`map-toggle ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => onToggle(m.id)}>
                    {on && <span aria-hidden="true">✓ </span>}
                    {text(m.name, lang)}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Chosen maps, each outlined in its realm's color, in the same order as the picker. */
export function MapChips({ maps, onRemove }: { maps: readonly MapDef[]; onRemove?: (id: string) => void }) {
  const { t, lang } = useI18n();
  return (
    <ul className="map-list">
      {groupByRealm(maps, lang).flatMap(({ realm, maps: ms }) =>
        ms.map((m) => {
          const name = text(m.name, lang);
          return (
            <li key={m.id} className="realm-outline map-chip" style={realmStyle(realm)} title={realm && text(realm.name, lang)}>
              {name}
              {onRemove && (
                <button type="button" className="chip-x" aria-label={`${t('common.remove')}: ${name}`} onClick={() => onRemove(m.id)}>
                  ×
                </button>
              )}
            </li>
          );
        }),
      )}
    </ul>
  );
}
