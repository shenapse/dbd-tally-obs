import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { text, type CasterState, type Lang, type TournamentState } from '@dto/core';
import { safeFilePart, sideName, stamp } from '../lib/format';
import { SceneView } from './Scenes';
import { STAGE_H, STAGE_W } from './Stage';
import { parseHex } from './theme';

export type PngBackdrop = 'transparent' | 'solid';

const IMG_TIMEOUT_MS = 4000;

/** Dark backdrop tinted with the theme's primary color (for social posts). */
function backdropCss(primary: string): string {
  const c = parseHex(primary);
  const tint = c ? `rgb(${c.map((v) => Math.round(11 + (v - 11) * 0.35)).join(',')})` : '#1b2130';
  return `radial-gradient(ellipse at 25% 15%, ${tint} 0%, #0b0d12 70%)`;
}

function waitImages(root: HTMLElement): Promise<unknown> {
  const imgs = [...root.querySelectorAll('img')];
  return Promise.all(
    imgs.map(
      (img) =>
        new Promise<void>((resolve) => {
          if (img.complete) return resolve();
          const done = () => resolve();
          img.addEventListener('load', done, { once: true });
          img.addEventListener('error', done, { once: true });
          setTimeout(done, IMG_TIMEOUT_MS);
        }),
    ),
  );
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/**
 * Render a scene exactly as the overlay draws it, unscaled at 1920×1080, and capture it as a PNG
 * data URL. The caller passes the state the overlay shows (for casters: the delayed state).
 */
export async function renderScenePng(state: TournamentState, cs: CasterState, viewTs: number, backdrop: PngBackdrop): Promise<string> {
  const host = document.createElement('div');
  host.className = 'ov-export-host';
  host.setAttribute('aria-hidden', 'true');
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    flushSync(() =>
      root.render(
        <div className="ov-export">
          {backdrop === 'solid' && <div className="ov-export-backdrop" style={{ background: backdropCss(state.config.theme.primary) }} />}
          <SceneView state={state} cs={cs} viewTs={viewTs} />
        </div>,
      ),
    );
    // Loaded on demand: overlays and most pages never need it.
    const { domToPng } = await import('modern-screenshot');
    const node = host.firstElementChild as HTMLElement;
    await waitImages(node);
    await document.fonts?.ready;
    await nextFrame();
    return await domToPng(node, {
      width: STAGE_W,
      height: STAGE_H,
      scale: 1,
      backgroundColor: backdrop === 'solid' ? '#0b0d12' : null,
      timeout: IMG_TIMEOUT_MS,
    });
  } finally {
    root.unmount();
    host.remove();
  }
}

/** `<event>-<scene>-<matchup>-<yyyymmdd-hhmm>.png` */
export function pngFileName(state: TournamentState, cs: CasterState, lang: Lang, d = new Date()): string {
  const event = safeFilePart(text(state.config.name, lang), 'event', 50);
  const m = cs.matchupId ? state.matchups[cs.matchupId] : undefined;
  let what = '';
  if ((cs.scene === 'groupTable' || cs.scene === 'bracket') && cs.focusId) {
    what = text(state.groups[cs.focusId]?.label ?? state.stages[cs.focusId]?.label, lang);
  }
  if (!what && m) what = `${sideName(state, m, 'a', lang)} vs ${sideName(state, m, 'b', lang)}`;
  return `${event}-${cs.scene}-${safeFilePart(what, 'none', 60)}-${stamp(d)}.png`;
}

export function downloadDataUrl(url: string, fileName: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
