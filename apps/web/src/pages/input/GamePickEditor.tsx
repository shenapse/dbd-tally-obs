import { useEffect, useRef, useState } from 'react';
import { firstKillerAfter, gameKillerName, gameMapName, hasGameData, isGameLocked, picksAfter, resolvePickChange, type AB, type GamePickChange, type Matchup } from '@dto/core';
import { useI18n } from '../../i18n';
import { PickSelects, usedPicks } from '../../components/GamePicks';
import { useStream } from '../../lib/streamContext';
import { useSideLabel } from '../../lib/useSideLabel';

/**
 * Killer, map and picking team of the game being entered. They are normally set before the match, so set picks are
 * shown as text behind a "Change" button. Changes are a draft until saved, and all are
 * saved in one entry: viewers never see a half-made change, and one undo takes it back.
 */
export function GamePickEditor({ m, game, canEdit: canEditMatchup }: { m: Matchup; game: number; canEdit: boolean }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const sideLabel = useSideLabel(m);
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
  // Once both halves are locked, so is the pick.
  const locked = isGameLocked(g);
  const canEdit = canEditMatchup && !locked;
  const used = usedPicks(config, g);
  if (!used.killer && !used.map && !used.pickedBy) return <p className="hint">{t('input.noPools')}</p>;

  const killer = gameKillerName(g, lang);
  const map = gameMapName(g, lang);
  const side = (x: AB | null) => (x ? sideLabel(x) : '');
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
        {used.pickedBy && (
          <span>
            <span className="muted">{t('input.pickedBy')}</span> <strong>{side(g.pickedBy) || '—'}</strong>
          </span>
        )}
        {canEditMatchup && locked && <span className="hint">{t('input.setLocked')}</span>}
        {canEdit && (
          <button ref={changeRef} type="button" className="btn-sm" aria-label={t('input.changePicksOf', { n: game + 1 })} onClick={() => setEditing(true)}>
            {t('input.changePicks')}
          </button>
        )}
      </div>
    );

  const change = resolvePickChange(config, g, chosen);
  const after = picksAfter(config, g, change);
  const first = g.halves[0].killer;
  const firstAfter = firstKillerAfter(config, g, change);
  const dirty = Object.keys(change).length > 0;
  const diffs = [
    ...(change.killerId !== undefined ? [{ label: t('input.killerPick'), from: killer, to: gameKillerName(after, lang) }] : []),
    ...(change.mapId !== undefined ? [{ label: t('input.map'), from: map, to: gameMapName(after, lang) }] : []),
    ...(change.pickedBy !== undefined ? [{ label: t('input.pickedBy'), from: side(g.pickedBy), to: side(after.pickedBy) }] : []),
    // Under the event rule the sides follow the picking team.
    ...(firstAfter !== first ? [{ label: t('matchups.firstKiller'), from: side(first), to: side(firstAfter) }] : []),
  ];
  const mapLost = change.mapId === null && chosen.mapId !== null;
  // Under the picker rule a new pick can swap the sides, which a locked half keeps.
  const movesLocked = firstAfter !== first && g.halves.some((h) => h.locked);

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
          m={m}
          picks={after}
          disabled={saving}
          autoFocus={editing}
          onKiller={(killerId) => setChosen((c) => ({ ...c, killerId }))}
          onMap={(mapId) => setChosen((c) => ({ ...c, mapId }))}
          onPickedBy={(pickedBy) => setChosen((c) => ({ ...c, pickedBy }))}
        />
        <button type="button" className="btn-primary" disabled={!dirty || saving || movesLocked} onClick={() => void save()}>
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
        {movesLocked && <p className="notice warn">{t('input.pickMovesLocked')}</p>}
        {diffs.some((d) => d.from) && hasGameData(g) && <p className="hint">{t('input.picksKeepData')}</p>}
      </div>
    </div>
  );
}
