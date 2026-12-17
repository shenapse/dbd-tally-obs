import { useEffect, useRef, useState } from 'react';
import { gameKillerName, gameMapName, hasGameData, picksAfter, resolvePickChange, type GamePickChange, type Matchup } from '@dto/core';
import { useI18n } from '../../i18n';
import { PickSelects, usedPicks } from '../../components/GamePicks';
import { useStream } from '../../lib/streamContext';

/**
 * Killer and map of the game being entered. They are normally set before the match, so set picks are
 * shown as text behind a "Change" button. Changes are a draft until saved, and killer and map are
 * saved in one entry: viewers never see a half-made change, and one undo takes it back.
 */
export function GamePickEditor({ m, game, canEdit }: { m: Matchup; game: number; canEdit: boolean }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const [editing, setEditing] = useState(false);
  /** Only what was chosen here, so that changes other staff save meanwhile are not reverted. */
  const [chosen, setChosen] = useState<GamePickChange>({});
  const [saving, setSaving] = useState(false);
  const changeRef = useRef<HTMLButtonElement>(null);
  const [refocus, setRefocus] = useState(false);

  // The focused button goes away with the form; hand focus back to "Change".
  useEffect(() => {
    if (!refocus) return;
    changeRef.current?.focus();
    setRefocus(false);
  }, [refocus]);

  const { config } = s.state;
  const g = m.games[game]!;
  const used = usedPicks(config, g);
  if (!used.killer && !used.map) return <p className="hint">{t('input.noPools')}</p>;

  const killer = gameKillerName(g, lang);
  const map = gameMapName(g, lang);
  const blank = (used.killer && !killer) || (used.map && !map);
  const touched = Object.keys(chosen).length > 0;

  if (!canEdit || !(editing || blank || touched))
    return (
      <div className="row wrap picks">
        {used.killer && (
          <span>
            <span className="muted">{t('input.killerPick')}</span> <strong>{killer || '—'}</strong>
          </span>
        )}
        {used.map && (
          <span>
            <span className="muted">{t('input.map')}</span> <strong>{map || '—'}</strong>
          </span>
        )}
        {canEdit && (
          <button ref={changeRef} type="button" className="btn-sm" aria-label={t('input.changePicksOf', { n: game + 1 })} onClick={() => setEditing(true)}>
            {t('input.changePicks')}
          </button>
        )}
      </div>
    );

  const change = resolvePickChange(config, g, chosen);
  const after = picksAfter(config, g, change);
  const dirty = Object.keys(change).length > 0;
  const diffs = [
    ...(change.killerId !== undefined ? [{ label: t('input.killerPick'), from: killer, to: gameKillerName(after, lang) }] : []),
    ...(change.mapId !== undefined ? [{ label: t('input.map'), from: map, to: gameMapName(after, lang) }] : []),
  ];
  const mapLost = change.mapId === null && chosen.mapId !== null;

  const close = () => {
    setChosen({});
    setEditing(false);
    setRefocus(true);
  };
  const save = async () => {
    setSaving(true);
    const ok = await s.append([{ type: 'game.setPick', payload: { matchupId: m.id, game, ...change } }]);
    setSaving(false);
    if (ok) close();
  };

  return (
    <div className="stack picks-form" role="group" aria-label={t('input.changePicksOf', { n: game + 1 })}>
      <div className="row wrap">
        <PickSelects
          picks={after}
          disabled={saving}
          autoFocus={editing}
          onKiller={(killerId) => setChosen((c) => ({ ...c, killerId }))}
          onMap={(mapId) => setChosen((c) => ({ ...c, mapId }))}
        />
        <button type="button" className="btn-primary" disabled={!dirty || saving} onClick={() => void save()}>
          {t('common.save')}
        </button>
        {(editing || touched) && (
          <button type="button" className="btn-ghost" disabled={saving} onClick={close}>
            {t('common.cancel')}
          </button>
        )}
      </div>
      <div className="picks-diff" role="status">
        {diffs.map((d) => (
          <div key={d.label}>
            <span className="muted">{d.label}</span> {d.from || '—'} → <strong>{d.to || '—'}</strong>
          </div>
        ))}
        {mapLost && <p className="notice warn">{t('input.mapLost', { map })}</p>}
        {diffs.some((d) => d.from) && hasGameData(g) && <p className="hint">{t('input.picksKeepData')}</p>}
      </div>
    </div>
  );
}
