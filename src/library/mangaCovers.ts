/**
 * Per-title custom cover overrides. A small persisted map of
 * `sourceId\0mangaUrl -> local file uri` so a user can replace a title's cover
 * with a local image (from the detail screen) or a page from the reader.
 *
 * Hydration is merge-safe: covers chosen before the stored map loads win, and
 * resets done in that window are not resurrected by the stored copy.
 */
import { useSyncExternalStore } from 'react';
import { makePersistence } from '../store/persist';

type CoverMap = Record<string, string>;

const store = makePersistence<CoverMap>('@kagari/mangaCovers/v1');

let covers: CoverMap = {};
let hydrated = false;
const clearedBeforeHydrate = new Set<string>();
const listeners = new Set<() => void>();

/** Stable key for a title's custom cover, shared with the native file store. */
export function mangaCoverKey(sourceId: string, url: string): string {
  return `${sourceId}\u0000${url}`;
}

function emit(): void {
  for (const l of listeners) l();
}

export function setMangaCover(sourceId: string, url: string, uri: string): void {
  const key = mangaCoverKey(sourceId, url);
  clearedBeforeHydrate.delete(key);
  covers = { ...covers, [key]: uri };
  emit();
  store.save(covers);
}

export function clearMangaCover(sourceId: string, url: string): void {
  const key = mangaCoverKey(sourceId, url);
  if (!hydrated) clearedBeforeHydrate.add(key);
  if (!(key in covers)) return;
  const next = { ...covers };
  delete next[key];
  covers = next;
  emit();
  store.save(covers);
}

/** Non-reactive lookup for imperative flows (e.g. tier-list export). */
export function getMangaCover(sourceId: string, url: string): string | undefined {
  return covers[mangaCoverKey(sourceId, url)];
}

async function hydrate(): Promise<void> {
  const stored = await store.load();
  if (stored && typeof stored === 'object') {
    const merged: CoverMap = {};
    for (const [key, value] of Object.entries(stored)) {
      if (typeof value === 'string' && !clearedBeforeHydrate.has(key)) merged[key] = value;
    }
    // Covers picked before hydration finished win over the stored map.
    covers = { ...merged, ...covers };
  }
  hydrated = true;
  emit();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/** Reactive custom cover for one title, or undefined when using the source cover. */
export function useCustomCover(sourceId: string, url: string): string | undefined {
  const key = mangaCoverKey(sourceId, url);
  return useSyncExternalStore(subscribe, () => covers[key]);
}

/** The title's custom cover when set, otherwise its own thumbnail url. */
export function useMangaCover(
  sourceId: string,
  url: string,
  fallback: string | undefined | null,
): string | undefined {
  const custom = useCustomCover(sourceId, url);
  return custom ?? fallback ?? undefined;
}

/** Reactive snapshot of every custom cover, keyed by `mangaCoverKey`. */
export function useMangaCovers(): CoverMap {
  return useSyncExternalStore(subscribe, () => covers);
}

hydrate().catch(() => {});
