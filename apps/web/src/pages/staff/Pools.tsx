import { useState, type FormEvent } from 'react';
import { KILLER_VOCAB, MAP_VOCAB, matchesVocab, REALM_VOCAB, text, type KillerDef, type MapDef, type VocabEntry } from '@dto/core';
import { useI18n } from '../../i18n';
import { byName } from '../../lib/format';
import { useStream } from '../../lib/streamContext';
import { useToast } from '../../lib/toast';
import { useDraft } from '../../lib/useDraft';
import { Empty } from '../../components/common';
import { MultiPick } from '../../components/MultiPick';
import { MapChips, RealmPicker } from '../../components/RealmMaps';

interface PoolsDraft {
  killers: KillerDef[];
  maps: MapDef[];
  pickerPlaysKillerFirst: boolean;
}

/** Add or remove vocabulary entries, keeping what is already in the pool and a stable (vocabulary) order. */
function withPicked<T extends MapDef>(pool: T[], vocab: readonly VocabEntry[], ids: string[], on: boolean): (T | MapDef)[] {
  if (!on) return pool.filter((x) => !ids.includes(x.id));
  const cur = new Map(pool.map((x) => [x.id, x]));
  const known = new Set(vocab.map((v) => v.id));
  return [
    ...vocab.filter((v) => cur.has(v.id) || ids.includes(v.id)).map((v) => cur.get(v.id) ?? { id: v.id, name: v.name }),
    ...pool.filter((x) => !known.has(x.id)),
  ];
}

/** Organizer: optional killer and map pools, which maps each killer may be played on, and the picker rule. All by clicking. */
export function Pools() {
  const { t, lang } = useI18n();
  const s = useStream();
  const toast = useToast();
  const { killers, maps, pickerPlaysKillerFirst } = s.state.config;
  const [draft, setDraft, dirty, reset] = useDraft<PoolsDraft>({ killers, maps, pickerPlaysKillerFirst });
  /** What is being edited: the map pool, one killer's maps, or nothing. */
  const [editMaps, setEditMaps] = useState(maps.length === 0);
  const [editKiller, setEditKiller] = useState<string | null>(null);

  const changeKillers = (ids: string[], on: boolean) => setDraft((d) => ({ ...d, killers: withPicked(d.killers, KILLER_VOCAB, ids, on) }));
  const changeMaps = (ids: string[], on: boolean) =>
    setDraft((d) => {
      const next = withPicked(d.maps, MAP_VOCAB, ids, on);
      const has = new Set(next.map((m) => m.id));
      // With no maps left there is nothing to restrict. Otherwise a killer that loses its last map
      // keeps an empty list, which must be resolved before saving (never silently "any map").
      const trim = ({ mapIds, ...k }: KillerDef): KillerDef => (mapIds && has.size ? { ...k, mapIds: mapIds.filter((x) => has.has(x)) } : k);
      // Spread keeps the key order: useDraft compares drafts as JSON.
      return { ...d, maps: next, killers: d.killers.map(trim) };
    });

  /** Clicking a map restricts the killer to it, then adds/removes maps; unticking the last one means any map again. */
  const toggleMap = (killerId: string, mapId: string) =>
    setDraft((d) => ({
      ...d,
      killers: d.killers.map(({ mapIds = [], ...k }) => {
        if (k.id !== killerId) return d.killers.find((x) => x.id === k.id)!;
        const on = new Set(mapIds);
        if (!on.delete(mapId)) on.add(mapId);
        return on.size ? { ...k, mapIds: d.maps.map((m) => m.id).filter((x) => on.has(x)) } : k;
      }),
    }));
  const anyMap = (killerId: string) =>
    setDraft((d) => ({ ...d, killers: d.killers.map((k) => (k.id === killerId ? { id: k.id, name: k.name } : k)) }));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const bad = draft.killers.find((k) => k.mapIds && !k.mapIds.length);
    if (bad) {
      toast.push('error', t('pools.needMap', { name: text(bad.name, lang) }));
      return;
    }
    if (await s.append([{ type: 'config.set', payload: draft }])) toast.push('success', t('settings.saved'));
  };

  return (
    <form className="stack" onSubmit={save}>
      <p className="hint">{t('pools.hint')}</p>
      <section className="card stack">
        <div className="row between">
          <h2>{t('pools.mapsCount', { n: draft.maps.length })}</h2>
          <EditButton open={editMaps} label={t('pools.maps')} onClick={() => setEditMaps(!editMaps)} />
        </div>
        {/* No chips while picking: a list growing above the picker would move its buttons under the pointer. */}
        {editMaps ? (
          <MapPoolPicker selected={new Set(draft.maps.map((m) => m.id))} onChange={changeMaps} />
        ) : draft.maps.length ? (
          <MapChips maps={draft.maps} onRemove={(id) => changeMaps([id], false)} />
        ) : (
          <Empty>{t('pools.noMaps')}</Empty>
        )}
      </section>

      <section className="card stack">
        <h2>{t('pools.killers')}</h2>
        <MultiPick
          label={t('pools.chooseKillers', { n: draft.killers.length })}
          options={KILLER_VOCAB}
          selected={new Set(draft.killers.map((k) => k.id))}
          onChange={changeKillers}
        />
        {draft.killers.length === 0 ? (
          <Empty>{t('pools.noKillers')}</Empty>
        ) : (
          <>
            {draft.maps.length > 0 && <p className="hint">{t('pools.combosHint')}</p>}
            <ul className="combos">
              {[...draft.killers].sort(byName(lang)).map((k) => {
                const name = text(k.name, lang);
                const open = editKiller === k.id;
                return (
                  <li key={k.id}>
                    <div className="combo-row">
                      <div className="combo-killer">
                        <strong>{name}</strong>
                        <button type="button" className="chip-x" aria-label={`${t('common.remove')}: ${name}`} onClick={() => changeKillers([k.id], false)}>
                          ×
                        </button>
                      </div>
                      {draft.maps.length > 0 && (
                        <>
                          <div className="combo-maps">
                            {open ? (
                              <button type="button" className={`map-toggle ${k.mapIds ? '' : 'on'}`} aria-pressed={!k.mapIds} onClick={() => anyMap(k.id)}>
                                {t('pools.anyMap')}
                              </button>
                            ) : !k.mapIds ? (
                              <span className="muted">{t('pools.anyMap')}</span>
                            ) : k.mapIds.length ? (
                              <MapChips maps={draft.maps.filter((m) => k.mapIds!.includes(m.id))} />
                            ) : null}
                            {k.mapIds?.length === 0 && <span className="notice warn">{t('pools.pickOne')}</span>}
                          </div>
                          <EditButton open={open} label={name} onClick={() => setEditKiller(open ? null : k.id)} />
                        </>
                      )}
                    </div>
                    {open && draft.maps.length > 0 && (
                      <div className="combo-edit" role="group" aria-label={t('pools.allowedMaps', { name })}>
                        <RealmPicker maps={draft.maps} isOn={(id) => !!k.mapIds?.includes(id)} onToggle={(id) => toggleMap(k.id, id)} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </section>

      <section className="card stack">
        <h2>{t('pools.rule')}</h2>
        <label className="check">
          <input
            type="checkbox"
            checked={draft.pickerPlaysKillerFirst}
            onChange={(e) => setDraft((d) => ({ ...d, pickerPlaysKillerFirst: e.target.checked }))}
          />
          {t('pools.pickerFirst')}
        </label>
        <p className="hint">{t('pools.pickerFirstHint')}</p>
      </section>

      <div className="sticky-actions">
        <button className="btn-primary" disabled={!dirty}>
          {t('common.save')}
        </button>
        {dirty && (
          <button type="button" className="btn-ghost" onClick={reset}>
            {t('common.cancel')}
          </button>
        )}
      </div>
    </form>
  );
}

function EditButton({ open, label, onClick }: { open: boolean; label: string; onClick: () => void }) {
  const { t } = useI18n();
  const action = t(open ? 'common.done' : 'common.edit');
  return (
    <button type="button" className="btn-sm" aria-expanded={open} aria-label={`${action}: ${label}`} onClick={onClick}>
      {action}
    </button>
  );
}

/** All maps of the game, with a search that also matches realm names. */
function MapPoolPicker({ selected, onChange }: { selected: ReadonlySet<string>; onChange: (ids: string[], on: boolean) => void }) {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const realms = new Set(REALM_VOCAB.filter((r) => matchesVocab(r, q)).map((r) => r.id));
  const shown = MAP_VOCAB.filter((m) => realms.has(m.realm ?? '') || matchesVocab(m, q));
  const ids = shown.map((m) => m.id);
  return (
    <div className="stack" role="group" aria-label={t('pools.maps')}>
      <div className="row map-search">
        <input
          type="search"
          className="grow"
          value={q}
          placeholder={t('pools.search')}
          aria-label={t('pools.search')}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
        />
        <button type="button" className="btn-sm" disabled={ids.every((id) => selected.has(id))} onClick={() => onChange(ids, true)}>
          {t('pools.selectAll')}
        </button>
        <button type="button" className="btn-sm" disabled={!ids.some((id) => selected.has(id))} onClick={() => onChange(ids, false)}>
          {t('common.clear')}
        </button>
      </div>
      {shown.length ? (
        <RealmPicker maps={shown} isOn={(id) => selected.has(id)} onToggle={(id) => onChange([id], !selected.has(id))} />
      ) : (
        <Empty>{t('pools.noMatch')}</Empty>
      )}
    </div>
  );
}
