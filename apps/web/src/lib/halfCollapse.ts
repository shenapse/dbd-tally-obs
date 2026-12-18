import { useSyncExternalStore } from 'react';
import type { HalfRef } from '@dto/core';

/**
 * Collapsed/expanded state of the input console's half panels. A view preference, so it is kept per browser.
 * Only explicit choices are stored; without one, a locked half starts collapsed and an unlocked half expanded.
 */
const KEY = 'dto.input.collapsed';
/** Oldest choices are dropped past this many, so the store can't grow without end over many events. */
const MAX = 400;

let choices: Record<string, boolean> = load();
const listeners = new Set<() => void>();

function load(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(KEY);
    const p: unknown = raw ? JSON.parse(raw) : null;
    if (p && typeof p === 'object') return Object.fromEntries(Object.entries(p).filter(([, v]) => typeof v === 'boolean')) as Record<string, boolean>;
  } catch {
    /* storage unavailable or bad value */
  }
  return {};
}

function save(next: Record<string, boolean>) {
  const entries = Object.entries(next);
  choices = entries.length > MAX ? Object.fromEntries(entries.slice(entries.length - MAX)) : next;
  try {
    localStorage.setItem(KEY, JSON.stringify(choices));
  } catch {
    /* ignore */
  }
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export const halfKey = (eventId: string, ref: HalfRef) => `${eventId}:${ref.matchupId}:${ref.game}:${ref.half}`;

export const isCollapsed = (key: string, locked: boolean) => choices[key] ?? locked;

/** Remember a choice; re-adding moves it to the newest end. */
export function setCollapsed(key: string, collapsed: boolean) {
  const { [key]: _old, ...rest } = choices;
  save({ ...rest, [key]: collapsed });
}

/** Forget the choice, so the half follows its lock again (used when this browser locks or unlocks it). */
export function resetCollapsed(key: string) {
  if (!(key in choices)) return;
  const { [key]: _old, ...rest } = choices;
  save(rest);
}

/** Re-renders when any choice changes. */
export function useCollapseChoices() {
  return useSyncExternalStore(subscribe, () => choices);
}
