import { useEffect, useRef, useState } from 'react';
import { canConfigure, matchupContext, sortedMatchups, type ClaimInfo } from '@dto/core';
import { useI18n } from '../../i18n';
import { sideName } from '../../lib/format';
import { useStream } from '../../lib/streamContext';
import { useToast } from '../../lib/toast';
import { Empty } from '../../components/common';
import { SeriesScore } from '../../components/MatchupBits';
import { MatchupInput } from './MatchupInput';

/** sessionStorage key of the selected matchup; also set by "Open in input" links. */
export const SEL_KEY = 'dto.input.selected';

/** Claim helpers shared by the list and the matchup view. */
export function useClaims() {
  const s = useStream();
  const toast = useToast();
  const { t } = useI18n();
  const labels = useRef(new Map<string, string>());
  for (const c of s.claims) labels.current.set(c.linkId, c.label);
  const myId = s.me?.linkId;
  const isOp = !!s.me && canConfigure(s.me.role);
  const claimOf = (mid: string): ClaimInfo | undefined => s.claims.find((c) => c.matchupId === mid);
  const holds = (mid: string) => !!myId && claimOf(mid)?.linkId === myId;

  const claim = async (matchupId: string, force = false) => {
    const held = claimOf(matchupId);
    if (force && held && !confirm(t('input.confirmForce', { name: holderLabel(held) }))) return;
    try {
      s.setClaims((await s.api.claim({ matchupId, ...(force ? { force: true } : {}) })).claims);
    } catch (e) {
      toast.error(e);
    }
  };
  const release = async (matchupId: string) => {
    try {
      s.setClaims((await s.api.release(matchupId)).claims);
    } catch (e) {
      toast.error(e);
    }
  };
  /** "Label (Role)" from GET /actors; falls back to claim labels, then a short link id. */
  const actorLabel = (linkId: string) => {
    if (linkId === myId) return t('common.you');
    const a = s.actors.get(linkId);
    if (a) return `${a.label} (${t(`role.${a.role}`)})`;
    return labels.current.get(linkId) ?? linkId.slice(0, 6);
  };
  function holderLabel(c: ClaimInfo): string {
    const a = s.actors.get(c.linkId);
    return a ? `${c.label || a.label} (${t(`role.${a.role}`)})` : c.label;
  }
  return { claimOf, holds, claim, release, isOp, myId, actorLabel, holderLabel };
}

export type Claims = ReturnType<typeof useClaims>;

export function ClaimControls({ matchupId, claims }: { matchupId: string; claims: Claims }) {
  const { t } = useI18n();
  const held = claims.claimOf(matchupId);
  if (!held)
    return (
      <button className="btn-sm btn-primary" onClick={() => claims.claim(matchupId)}>
        {t('input.claim')}
      </button>
    );
  if (held.linkId === claims.myId)
    return (
      <button className="btn-sm" onClick={() => claims.release(matchupId)}>
        {t('input.release')}
      </button>
    );
  return claims.isOp ? (
    <button className="btn-sm btn-danger" onClick={() => claims.claim(matchupId, true)}>
      {t('input.forceTake')}
    </button>
  ) : null;
}

export function ClaimBadge({ matchupId, claims }: { matchupId: string; claims: Claims }) {
  const { t } = useI18n();
  const held = claims.claimOf(matchupId);
  if (!held) return <span className="tag">{t('input.free')}</span>;
  if (held.linkId === claims.myId) return <span className="tag tag-ok">{t('input.mine')}</span>;
  return <span className="tag tag-warn">{t('input.heldBy', { name: claims.holderLabel(held) })}</span>;
}

export function InputConsole() {
  const { t, lang } = useI18n();
  const s = useStream();
  const claims = useClaims();
  const [selected, setSelected] = useState<string | null>(() => sessionStorage.getItem(SEL_KEY));
  const [hideDone, setHideDone] = useState(false);
  const list = sortedMatchups(s.state).filter((m) => !hideDone || !m.declaredWinner || m.id === selected);

  useEffect(() => {
    if (selected) sessionStorage.setItem(SEL_KEY, selected);
  }, [selected]);

  const current = selected ? s.state.matchups[selected] : undefined;

  return (
    <div className="console">
      <aside className="console-list card">
        <div className="row between">
          <h3>{t('input.matchups')}</h3>
          <label className="check small">
            <input type="checkbox" checked={hideDone} onChange={(e) => setHideDone(e.target.checked)} />
            {t('input.hideDone')}
          </label>
        </div>
        {list.length === 0 ? (
          <Empty>{t('matchups.empty')}</Empty>
        ) : (
          <ul className="mlist">
            {list.map((m) => (
              <li key={m.id} className={m.id === selected ? 'on' : ''}>
                <button type="button" className="mlist-main" onClick={() => setSelected(m.id)}>
                  <span className="muted small">{matchupContext(s.state, m, lang)}</span>
                  <span>
                    {sideName(s.state, m, 'a', lang, t('common.tbd'))} <SeriesScore m={m} /> {sideName(s.state, m, 'b', lang, t('common.tbd'))}
                  </span>
                </button>
                <div className="row tight">
                  {m.live && !m.declaredWinner && <span className="tag tag-live-static">● {t('live.onAir')}</span>}
                  <ClaimBadge matchupId={m.id} claims={claims} />
                  <ClaimControls matchupId={m.id} claims={claims} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </aside>
      <div className="console-main">
        {current ? <MatchupInput key={current.id} m={current} claims={claims} /> : <Empty>{t('input.selectMatchup')}</Empty>}
      </div>
    </div>
  );
}
