import { eventMatchupId, reduce, type LogEntry, type Matchup } from '@dto/core';
import { useI18n } from '../../i18n';
import { activeRevokerOf, describeEntry } from '../../lib/describe';
import { fmtTime } from '../../lib/format';
import { lockedHalfTouched } from '../../lib/locks';
import { useStream } from '../../lib/streamContext';
import { useConfirmRetarget } from '../../lib/useConfirmRetarget';
import { Empty } from '../../components/common';

const MAX_ROWS = 300;

/** Log entries for one matchup, newest first, with undo (revoke) and redo (revoke the revoke). */
export function History({ m, canUndo, actorLabel }: { m: Matchup; canUndo: boolean; actorLabel: (linkId: string) => string }) {
  const { t, lang } = useI18n();
  const s = useStream();
  const p = s.projector;
  const confirmRetarget = useConfirmRetarget();
  const lookup = (seq: number) => p.bySeq(seq);

  const rows: LogEntry[] = [];
  for (let i = p.entries.length - 1; i >= 0 && rows.length < MAX_ROWS; i--) {
    const e = p.entries[i]!;
    if (eventMatchupId(e, lookup) === m.id) rows.push(e);
  }

  const revoke = (seq: number, e: LogEntry) => {
    const ev = { type: 'revoke', payload: { seq } } as const;
    const locked = lockedHalfTouched(e, s.state, lookup);
    if (locked && !confirm(t('input.confirmUndoLocked', { game: locked.game + 1, half: locked.half + 1 }))) return;
    // Undoing or redoing a matchup winner can swap teams further down the bracket.
    if (e.type === 'matchup.declareWinner') {
      const after = reduce([...p.entries, { ...ev, seq: p.cursor + 1, ts: Date.now(), actor: e.actor }]);
      if (!confirmRetarget(after)) return;
    }
    void s.append([ev]);
  };
  const undo = (e: LogEntry) => revoke(e.seq, e);
  const redo = (e: LogEntry) => {
    const r = activeRevokerOf(p, e.seq);
    if (r) revoke(r.seq, e);
  };

  return (
    <section className="card">
      <h3>{t('input.history')}</h3>
      {rows.length === 0 ? (
        <Empty>{t('input.noHistory')}</Empty>
      ) : (
        <ol className="history">
          {rows.map((e) => {
            const active = p.isActive(e.seq);
            const isRevoke = e.type === 'revoke';
            return (
              <li key={e.seq} className={`${active ? '' : 'inactive'} ${isRevoke ? 'meta' : ''}`}>
                <span className="mono muted">#{e.seq}</span>
                <span className="mono muted">{fmtTime(e.ts, lang)}</span>
                <span className="muted actor" title={actorLabel(e.actor)}>
                  {actorLabel(e.actor)}
                </span>
                <span className="desc">{describeEntry(e, s.state, p, lang)}</span>
                {!isRevoke && canUndo && (
                  <span className="hist-actions">
                    {active ? (
                      <button className="btn-sm" onClick={() => undo(e)} aria-label={`${t('input.undo')} #${e.seq}`}>
                        {t('input.undo')}
                      </button>
                    ) : (
                      <button className="btn-sm" onClick={() => redo(e)} disabled={!activeRevokerOf(p, e.seq)} aria-label={`${t('input.redo')} #${e.seq}`}>
                        {t('input.redo')}
                      </button>
                    )}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
