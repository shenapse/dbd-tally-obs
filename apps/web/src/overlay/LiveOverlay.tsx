import type { CasterState, TournamentState } from '@dto/core';
import { useNow } from '../lib/streamContext';
import type { EventStream } from '../lib/useEventStream';
import { hasRunningTimer, SceneView } from './Scenes';
import { OverlayStage } from './Stage';

/**
 * Stream time for running stopwatches: in follow mode the viewer is `delayMs` behind the
 * server clock; in hold mode the view is frozen at the last visible entry.
 */
export function viewTime(state: TournamentState, cs: CasterState, serverNow: number): number {
  if (cs.mode === 'hold') return state.cursorTs;
  return Math.max(state.cursorTs, serverNow - cs.delayMs);
}

/** The caster's overlay, driven by its delayed stream and server-side caster state. */
export function LiveOverlay({ stream, forceVisible, override }: { stream: EventStream; forceVisible?: boolean; /** Local, not yet saved changes (preview only). */ override?: Partial<CasterState> }) {
  const base = stream.caster?.state;
  const cs = base && override ? { ...base, ...override } : base;
  const running = cs ? hasRunningTimer(stream.state, cs) : false;
  useNow(running ? 50 : 1000);
  if (!cs) return null;
  const hidden = !cs.visible;
  return (
    <OverlayStage>
      {(!hidden || forceVisible) && (
        <div style={hidden ? { opacity: 0.35 } : undefined}>
          <SceneView state={stream.state} cs={cs} viewTs={viewTime(stream.state, cs, stream.serverNow())} />
        </div>
      )}
    </OverlayStage>
  );
}
