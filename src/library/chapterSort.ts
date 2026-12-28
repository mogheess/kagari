/**
 * Titles whose chapters are listed oldest first.
 *
 * Newest first is the default, so only the titles switched away from it are
 * kept. Keyed by `(sourceId, mangaUrl)` and persisted; reactive via
 * useSyncExternalStore.
 */
import { useSyncExternalStore } from 'react';
import { makePersistence } from '../store/persist';

type OldestFirstMap = Record<string, true>;

const store = makePersistence<OldestFirstMap>('@kagari/chapterSort/v1');

let oldestFirst: OldestFirstMap = {};
let hydrated = false;
// Titles changed before the stored copy arrived keep the newer choice.
const touchedBeforeHydrate = new Set<string>();
const listeners = new Set<() => void>();

const keyOf = (sourceId: string, mangaUrl: string) => `${sourceId}\u0000${mangaUrl}`;

function emit(): void {
  for (const l of listeners) l();
}

async function hydrate(): Promise<void> {
  const stored = await store.load();
  if (stored && typeof stored === 'object') {
    const merged: OldestFirstMap = { ...stored };
    for (const key of touchedBeforeHydrate) {
      if (oldestFirst[key]) merged[key] = true;
      else delete merged[key];
    }
    oldestFirst = merged;
  }
  hydrated = true;
  emit();
  if (touchedBeforeHydrate.size > 0) store.save(oldestFirst);
}

export function setOldestFirst(sourceId: string, mangaUrl: string, value: boolean): void {
  const key = keyOf(sourceId, mangaUrl);
  const next = { ...oldestFirst };
  if (value) next[key] = true;
  else delete next[key];
  oldestFirst = next;
  emit();
  // Saving before the stored copy has loaded would overwrite it; hydrate
  // saves the merged result instead.
  if (hydrated) store.save(oldestFirst);
  else touchedBeforeHydrate.add(key);
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

const getSnapshot = () => oldestFirst;

/** Whether a title's chapters are listed oldest first. */
export function useOldestFirst(sourceId: string, mangaUrl: string): boolean {
  return useSyncExternalStore(subscribe, getSnapshot)[keyOf(sourceId, mangaUrl)] === true;
}

hydrate().catch(() => {});
