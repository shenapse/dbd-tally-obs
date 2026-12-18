import { useEffect } from 'react';
import { useParams } from 'react-router';
import { EVENT_ID_RE } from '@dto/core';
import { useHashSecret } from '../lib/hashAuth';
import { useEventStream } from '../lib/useEventStream';
import { LiveOverlay } from '../overlay/LiveOverlay';
import '../overlay/overlay.css';

/** OBS browser source: transparent page, 1920×1080 stage scaled to the viewport. */
export function OverlayPage() {
  const { eventId = '' } = useParams();
  const secret = useHashSecret();
  useEffect(() => {
    document.documentElement.classList.add('overlay-mode');
    return () => document.documentElement.classList.remove('overlay-mode');
  }, []);
  if (!secret || !EVENT_ID_RE.test(eventId)) return null;
  return <OverlayConnected eventId={eventId} secret={secret} />;
}

function OverlayConnected({ eventId, secret }: { eventId: string; secret: string }) {
  const stream = useEventStream(eventId, secret);
  if (stream.status === 'unauthorized' || stream.status === 'expired' || stream.status === 'deleted' || (stream.me && stream.me.role !== 'caster')) return null;
  return (
    <div className="ov-page">
      <LiveOverlay stream={stream} />
    </div>
  );
}
