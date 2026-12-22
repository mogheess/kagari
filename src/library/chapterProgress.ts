/**
 * Per-chapter read progress, keyed by (sourceId, chapterUrl).
 *
 * Mirrors Mihon's chapter read-state: each chapter tracks the furthest page
 * reached and whether it's fully read, independent of whether the manga is in
 * the library. The detail screen uses this to dim read chapters and show a
 * "Page X / Y" hint on partially-read ones. Persisted with AsyncStorage and
 * exposed reactively via useSyncExternalStore.
 */
import { useSyncExternalStore } from 'react';
import { makePersistence } from '../store/persist';

export interface ChapterProgress {
  /** Furthest page reached (1-based). */
  lastPage: number;
  /** Total pages in the chapter, when known. */
  pageCount: number;
  /** Whether the chapter has been read to the end. */
  read: boolean;
  /** Epoch millis of the last update. */
  readAt: number;
}

/** Cap entries so the store stays small. */
const MAX_ENTRIES = 5000;
const store = makePersistence<Record<string, ChapterProgress>>('@kagari/chapterProgress/v1');

let progress: Record<string, ChapterProgress> = {};
let hydrated = false;
const listeners = new Set<() => void>();

export function chapterKey(sourceId: string, chapterUrl: string): string {
  return `${sourceId}\u0000${chapterUrl}`;
}

function emit(): void {
  for (const l of listeners) l();
}

function persist(): void {
  store.save(progress);
}

/** Drops the oldest entries if the store grows past the cap. */
function prune(): void {
  const keys = Object.keys(progress);
  if (keys.length <= MAX_ENTRIES) return;
  const sorted = keys
    .map(k => [k, progress[k].readAt] as const)
    .sort((a, b) => b[1] - a[1])
    .slice(0, MAX_ENTRIES);
  const next: Record<string, ChapterProgress> = {};
  for (const [k] of sorted) next[k] = progress[k];
  progress = next;
}

async function hydrate(): Promise<void> {
  const stored = await store.load();
  if (stored && typeof stored === 'object') {
    // In-memory updates recorded before hydrate finished win.
    progress = { ...stored, ...progress };
  }
  hydrated = true;
  emit();
  persist();
}

/** Resolves once the persisted read state has loaded. */
export function whenChapterProgressHydrated(): Promise<void> {
  if (hydrated) return Promise.resolve();
  return new Promise(resolve => {
    const check = () => {
      if (!hydrated) return;
      listeners.delete(check);
      resolve();
    };
    listeners.add(check);
  });
}

/**
 * Records reading progress for a chapter. `page` and `pageCount` are 1-based /
 * total. A chapter is marked read once the last page is reached. No-ops if
 * nothing meaningful changed so the reader can call this freely.
 */
export function recordChapterProgress(
  sourceId: string,
  chapterUrl: string,
  page: number,
  pageCount: number,
): void {
  if (pageCount <= 0) return;
  const key = chapterKey(sourceId, chapterUrl);
  const prev = progress[key];
  const lastPage = Math.max(prev?.lastPage ?? 0, page);
  const read = (prev?.read ?? false) || page >= pageCount;
  if (prev && prev.lastPage === lastPage && prev.read === read && prev.pageCount === pageCount) {
    return;
  }
  progress = {
    ...progress,
    [key]: { lastPage, pageCount, read, readAt: Date.now() },
  };
  prune();
  emit();
  persist();
}

export interface ChapterProgressImport {
  sourceId: string;
  chapterUrl: string;
  lastPage: number;
  pageCount: number;
  read: boolean;
  readAt: number;
}

/**
 * Bulk-merges chapter read state (used by the Mihon importer). Never downgrades
 * existing progress: read stays read, and the furthest page only advances.
 * Returns the number of chapter entries created or upgraded.
 */
export function importChapterProgress(entries: ChapterProgressImport[]): number {
  let changed = 0;
  const next = { ...progress };
  for (const e of entries) {
    const key = chapterKey(e.sourceId, e.chapterUrl);
    const prev = next[key];
    const lastPage = Math.max(prev?.lastPage ?? 0, e.lastPage);
    const read = (prev?.read ?? false) || e.read;
    const pageCount = Math.max(prev?.pageCount ?? 0, e.pageCount);
    if (prev && prev.lastPage === lastPage && prev.read === read && prev.pageCount === pageCount) {
      continue;
    }
    next[key] = { lastPage, pageCount, read, readAt: Math.max(prev?.readAt ?? 0, e.readAt) };
    changed += 1;
  }
  if (changed > 0) {
    progress = next;
    prune();
    emit();
    persist();
  }
  return changed;
}

/**
 * Moves read state to a chapter's new URL after a source renames chapter ids,
 * merging with anything already recorded under the new key. Returns how many
 * old entries were moved.
 */
export function remapChapterProgress(
  sourceId: string,
  remaps: readonly { from: string; to: string }[],
): number {
  let moved = 0;
  let next = progress;
  for (const { from, to } of remaps) {
    if (from === to) continue;
    const oldKey = chapterKey(sourceId, from);
    const old = next[oldKey];
    if (!old) continue;
    if (next === progress) next = { ...progress };
    const newKey = chapterKey(sourceId, to);
    const current = next[newKey];
    if (current) {
      next[newKey] = {
        lastPage: Math.max(current.lastPage, old.lastPage),
        pageCount: Math.max(current.pageCount, old.pageCount),
        read: current.read || old.read,
        readAt: Math.max(current.readAt, old.readAt),
      };
    } else {
      next[newKey] = old;
    }
    delete next[oldKey];
    moved += 1;
  }
  if (moved > 0) {
    progress = next;
    prune();
    emit();
    persist();
  }
  return moved;
}

/** Non-reactive snapshot of all chapter progress (for migration). */
export function getChapterProgressSnapshot(): Record<string, ChapterProgress> {
  return progress;
}

/** Read state for one chapter, without touching the store. */
function withRead(prev: ChapterProgress | undefined, read: boolean): ChapterProgress {
  return {
    // Marking read implies the whole chapter was seen; marking unread rewinds
    // to the start so the row stops showing a "Page X / Y" hint.
    lastPage: read ? Math.max(prev?.lastPage ?? 0, prev?.pageCount ?? 0) : 0,
    pageCount: prev?.pageCount ?? 0,
    read,
    readAt: Date.now(),
  };
}

/** Explicitly sets the read flag for a chapter (e.g. a manual toggle). */
export function setChapterRead(sourceId: string, chapterUrl: string, read: boolean): void {
  const key = chapterKey(sourceId, chapterUrl);
  progress = { ...progress, [key]: withRead(progress[key], read) };
  emit();
  persist();
}

/**
 * Sets the read flag for many chapters at once.
 *
 * One store write and one notification for the whole batch — calling
 * [setChapterRead] in a loop would re-render and re-serialize per chapter,
 * which is visibly slow on a 500-chapter selection.
 *
 * Returns the number of chapters whose state actually changed.
 */
export function setChaptersRead(
  sourceId: string,
  chapterUrls: readonly string[],
  read: boolean,
): number {
  const next = { ...progress };
  let changed = 0;
  for (const url of chapterUrls) {
    const key = chapterKey(sourceId, url);
    const prev = next[key];
    if (prev?.read === read && (read || (prev?.lastPage ?? 0) === 0)) continue;
    next[key] = withRead(prev, read);
    changed += 1;
  }
  if (changed === 0) return 0;
  progress = next;
  prune();
  emit();
  persist();
  return changed;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot(): Record<string, ChapterProgress> {
  return progress;
}

/** Reactive map of all chapter progress, keyed by `chapterKey`. */
export function useChapterProgress(): Record<string, ChapterProgress> {
  return useSyncExternalStore(subscribe, getSnapshot);
}

void hydrate();
