/**
 * Library updates: detect new chapters for followed titles.
 *
 * Chapters are never stored in a backup — they're live-fetched per source — so
 * "what's new in my library" needs an active scan. For each favorite we fetch the
 * current chapter list, diff it against the last-seen set (a per-manga snapshot of
 * chapter urls), and record any genuinely new chapters into a feed the Updates tab
 * renders. The first time a manga is seen it's baselined silently so the backlog
 * doesn't flood the feed.
 *
 * The scan runs on launch/foreground/hourly via `UpdateBootstrap` (throttled
 * here) and on manual pull-to-refresh (`force`). While the app is closed a
 * native WorkManager job (`LibraryUpdateWorker`) runs the same diff against
 * these snapshots and leaves what it finds in an inbox;
 * `mergeBackgroundUpdates` folds that into the feed and snapshots here.
 */
import { useSyncExternalStore } from 'react';
import { makePersistence } from '../store/persist';
import { getFavorites, subscribeFavorites, favoritesHydrated } from './favorites';
import {
  getHiddenScanlators,
  scanlatorFiltersReady,
  withoutHiddenScanlators,
} from './scanlatorFilters';
import { onlyNewChapters, rememberChapters, type KnownChapters } from './knownChapters';
import type { ChapterDto, Engine, MangaDto, MangaStatus } from '../engine/types';

export interface LibraryUpdate {
  sourceId: string;
  mangaUrl: string;
  title: string;
  thumbnailUrl?: string;
  /** How many new chapters were found in the detection that created this entry. */
  newCount: number;
  /** The newest new chapter (what a tap should head toward). */
  latestChapterName: string;
  latestChapterUrl: string;
  /** Epoch millis the new chapter(s) were detected. */
  foundAt: number;
  /**
   * Always 'new' (freshly published chapters) when present. Feeds from older
   * versions also held 'added' entries for titles just added to the library;
   * those are dropped on load.
   */
  kind?: 'new';
}

interface UpdatesMeta {
  /** Last scan time (throttles automatic checks). */
  lastChecked: number;
  /** Last time the user viewed the Updates tab (drives the unseen badge). */
  lastSeen: number;
}

const feedStore = makePersistence<LibraryUpdate[]>('@kagari/libraryUpdates/v1');
const snapStore = makePersistence<Record<string, string[]>>('@kagari/librarySnapshots/v1');
const knownStore = makePersistence<Record<string, KnownChapters>>('@kagari/libraryKnownChapters/v1');
const metaStore = makePersistence<UpdatesMeta>('@kagari/libraryUpdates-meta/v1');

/** Don't auto-rescan more than once per this window (manual checks pass force). */
const CHECK_TTL_MS = 6 * 60 * 60 * 1000;
/** Cap the feed so the store stays small. */
const MAX_FEED = 300;
/** Cap stored urls per manga (effectively "all" for normal series). */
const MAX_SNAPSHOT_PER_MANGA = 4000;
/** Bound concurrent per-manga chapter fetches during a scan. */
const SCAN_CONCURRENCY = 3;

let feed: LibraryUpdate[] = [];
let snapshots: Record<string, string[]> = {};
let knownChapters: Record<string, KnownChapters> = {};
let meta: UpdatesMeta = { lastChecked: 0, lastSeen: 0 };
let checking = false;
let pendingForce = false;
let pendingForceWaiters: Array<{ resolve: () => void; reject: (error: unknown) => void }> = [];
const listeners = new Set<() => void>();

const keyOf = (sourceId: string, url: string) => `${sourceId}\u0000${url}`;
const detKey = (u: LibraryUpdate) => `${u.sourceId}\u0000${u.mangaUrl}\u0000${u.latestChapterUrl}`;

function emit(): void {
  for (const l of listeners) l();
}

let resolveHydrated: () => void = () => {};
const hydrated = new Promise<void>(resolve => {
  resolveHydrated = resolve;
});

async function hydrate(): Promise<void> {
  const [f, s, k, m] = await Promise.all([
    feedStore.load(),
    snapStore.load(),
    knownStore.load(),
    metaStore.load(),
  ]);
  if (Array.isArray(f)) {
    // "Added to library" entries turned up hours after the add (on the next
    // scan) and said nothing the library doesn't, so they're gone.
    const kept = f.filter(u => (u as { kind?: string }).kind !== 'added');
    // Feeds saved by older builds could be out of order; sort so the newest
    // entry is always first (markUpdatesSeen relies on it too).
    feed = sortFeed(kept);
    if (feed.length !== f.length || feed.some((u, i) => u !== f[i])) feedStore.save(feed);
  }
  if (s && typeof s === 'object') snapshots = s;
  if (k && typeof k === 'object') knownChapters = k;
  if (m && typeof m === 'object') meta = { lastChecked: m.lastChecked ?? 0, lastSeen: m.lastSeen ?? 0 };
  emit();
  // Clean up anything left over from a title removed in a previous session.
  pruneRemovedFavorites();
}
void hydrate().finally(() => resolveHydrated());

/**
 * Drops feed entries and tracking snapshots for titles no longer in the library.
 * Removing a manga should also remove it from Updates and stop tracking it — the
 * scan already only looks at current favorites, this clears the stale leftovers.
 *
 * Guarded on favorites hydration so the brief empty window at startup (library
 * not loaded yet) can't wipe a real feed.
 */
function pruneRemovedFavorites(): void {
  if (!favoritesHydrated()) return;
  const live = new Set(getFavorites().map(f => keyOf(f.sourceId, f.url)));

  const nextFeed = feed.filter(u => live.has(keyOf(u.sourceId, u.mangaUrl)));
  const feedChanged = nextFeed.length !== feed.length;
  if (feedChanged) {
    feed = nextFeed;
    feedStore.save(feed);
  }

  // Drop snapshots for removed titles so a later re-add baselines fresh.
  let snapChanged = false;
  for (const key of Object.keys(snapshots)) {
    if (!live.has(key)) {
      delete snapshots[key];
      delete knownChapters[key];
      snapChanged = true;
    }
  }
  if (snapChanged) {
    snapStore.save(snapshots);
    knownStore.save(knownChapters);
  }

  if (feedChanged) emit();
}

// Removing a title from the library prunes it from Updates immediately.
subscribeFavorites(pruneRemovedFavorites);

/** Newest-first: by chapter number when known, else by upload date. */
function byNewest(a: ChapterDto, b: ChapterDto): number {
  if (a.chapterNumber >= 0 && b.chapterNumber >= 0 && a.chapterNumber !== b.chapterNumber) {
    return b.chapterNumber - a.chapterNumber;
  }
  return (b.dateUpload || 0) - (a.dateUpload || 0);
}

/** Capped, newest-first url snapshot of a manga's current chapter list. */
function snapshotUrls(chapters: ChapterDto[]): string[] {
  const urls = chapters.slice().sort(byNewest).map(c => c.url);
  return urls.length > MAX_SNAPSHOT_PER_MANGA ? urls.slice(0, MAX_SNAPSHOT_PER_MANGA) : urls;
}

/**
 * Union of the current chapter list and the previous snapshot, so a transient
 * partial response (timeout, source hiccup) can't shrink the baseline and make
 * the next full fetch flood the feed with re-flagged "new" chapters.
 */
function mergedSnapshot(prev: string[] | undefined, chapters: ChapterDto[]): string[] {
  const current = snapshotUrls(chapters);
  if (!prev || prev.length === 0) return current;
  const seen = new Set(current);
  for (const url of prev) {
    if (!seen.has(url)) {
      seen.add(url);
      current.push(url);
    }
  }
  return current.length > MAX_SNAPSHOT_PER_MANGA
    ? current.slice(0, MAX_SNAPSHOT_PER_MANGA)
    : current;
}

/** Newest first, so a merge can't leave an older entry above a newer one. */
function sortFeed(entries: LibraryUpdate[]): LibraryUpdate[] {
  return entries.slice().sort((a, b) => b.foundAt - a.foundAt);
}

/** Prepends freshly-found updates, de-duplicated by manga+chapter, capped. */
function mergeFeed(found: LibraryUpdate[]): void {
  const seen = new Set(feed.map(detKey));
  const fresh = found.filter(u => !seen.has(detKey(u)));
  if (fresh.length === 0) return;
  feed = sortFeed([...fresh, ...feed]).slice(0, MAX_FEED);
}

/**
 * Scans the library for new chapters. Best-effort: a source that's offline, not
 * installed, or errors is skipped without disturbing its snapshot. Throttled
 * unless `force` (manual pull-to-refresh).
 */
export async function checkLibraryUpdates(engine: Engine, opts?: { force?: boolean }): Promise<void> {
  if (checking) {
    // Don't silently swallow a manual pull-to-refresh that races an automatic
    // scan — run it again once the current scan finishes.
    if (opts?.force) {
      pendingForce = true;
      return new Promise<void>((resolve, reject) => {
        pendingForceWaiters.push({ resolve, reject });
      });
    }
    return;
  }
  if (!opts?.force && meta.lastChecked && Date.now() - meta.lastChecked < CHECK_TTL_MS) return;

  const favs = getFavorites();
  if (favs.length === 0) {
    meta = { ...meta, lastChecked: Date.now() };
    metaStore.save(meta);
    return;
  }

  checking = true;
  emit();
  await scanlatorFiltersReady();

  const found: LibraryUpdate[] = [];
  let snapChanged = false;
  let anySuccess = false;
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (cursor < favs.length) {
      const f = favs[cursor++];
      const key = keyOf(f.sourceId, f.url);
      let chapters: ChapterDto[] | null = null;
      try {
        chapters = await engine.getChapters(f.sourceId, f.url, f.memo);
        anySuccess = true;
      } catch {
        chapters = null; // source down / not installed
      }
      const hasChapters = !!chapters && chapters.length > 0;

      // Nothing fetched — leave the snapshot untouched.
      if (!hasChapters) continue;

      const prev = snapshots[key];
      snapshots[key] = mergedSnapshot(prev, chapters!);
      // Missing for a title last checked before these were kept; that one
      // check goes by links alone.
      const prevChapters = knownChapters[key];
      knownChapters[key] = rememberChapters(prevChapters, chapters!);
      snapChanged = true;

      // First time we've seen this manga: baseline silently so the backlog
      // doesn't flood the feed.
      if (!prev) continue;

      // Counted from what the title page shows: chapters from a group hidden
      // on this title aren't new to the reader. The snapshot above keeps
      // every chapter, so showing the group again later doesn't flood.
      const known = new Set(prev);
      const shown = withoutHiddenScanlators(chapters!, getHiddenScanlators(f.sourceId, f.url));
      const unseen = shown.filter(c => !known.has(c.url));
      const newChapters = prevChapters ? onlyNewChapters(unseen, chapters!, prevChapters) : unseen;
      if (newChapters.length === 0) continue;

      const newest = newChapters.slice().sort(byNewest)[0];
      found.push({
        sourceId: f.sourceId,
        mangaUrl: f.url,
        title: f.title,
        thumbnailUrl: f.thumbnailUrl,
        newCount: newChapters.length,
        latestChapterName: newest.name,
        latestChapterUrl: newest.url,
        foundAt: Date.now(),
      });
    }
  };

  try {
    await Promise.all(
      Array.from({ length: Math.min(SCAN_CONCURRENCY, favs.length) }, () => worker()),
    );
    if (found.length > 0) {
      mergeFeed(found);
      feedStore.save(feed);
    }
    if (snapChanged) {
      snapStore.save(snapshots);
      knownStore.save(knownChapters);
    }
    // A scan where every source failed (offline, all blocked) did no useful
    // work; don't throttle the next attempt for 6 hours on its account.
    if (anySuccess) {
      meta = { ...meta, lastChecked: Date.now() };
      metaStore.save(meta);
    }
  } finally {
    checking = false;
    emit();
    if (pendingForce) {
      pendingForce = false;
      const waiters = pendingForceWaiters;
      pendingForceWaiters = [];
      try {
        await checkLibraryUpdates(engine, { force: true });
        for (const waiter of waiters) waiter.resolve();
      } catch (error) {
        for (const waiter of waiters) waiter.reject(error);
      }
    }
  }
}

/**
 * Folds in what the background check found while the app was closed: its
 * entries join the feed, and the chapters it saw join the snapshots so the
 * in-app scan doesn't report them a second time.
 */
export async function mergeBackgroundUpdates(engine: Engine): Promise<void> {
  await hydrated;
  let inbox;
  try {
    inbox = await engine.takeBackgroundUpdates();
  } catch {
    return;
  }
  const live = new Set(getFavorites().map(f => keyOf(f.sourceId, f.url)));
  let snapChanged = false;
  for (const [key, urls] of Object.entries(inbox.snapshots ?? {})) {
    const prev = snapshots[key];
    // A title removed since the check ran (or never baselined) isn't tracked.
    if (!prev || !live.has(key)) continue;
    const seen = new Set(prev);
    const added = urls.filter(url => !seen.has(url));
    if (added.length === 0) continue;
    snapshots[key] = [...added, ...prev].slice(0, MAX_SNAPSHOT_PER_MANGA);
    snapChanged = true;
  }
  const found: LibraryUpdate[] = (inbox.updates ?? [])
    .filter(u => live.has(keyOf(u.sourceId, u.mangaUrl)))
    .map(u => ({ ...u, thumbnailUrl: u.thumbnailUrl ?? undefined, kind: u.kind ?? 'new' }));
  const before = feed.length;
  if (found.length > 0) mergeFeed(found);
  if (feed.length !== before) feedStore.save(feed);
  if (snapChanged) snapStore.save(snapshots);
  if (feed.length !== before || snapChanged) emit();
}

/** Removes one entry from the feed (the per-row dismiss). */
export function removeLibraryUpdate(sourceId: string, mangaUrl: string, latestChapterUrl: string): void {
  const next = feed.filter(
    u => !(u.sourceId === sourceId && u.mangaUrl === mangaUrl && u.latestChapterUrl === latestChapterUrl),
  );
  if (next.length === feed.length) return;
  feed = next;
  feedStore.save(feed);
  emit();
}

/** Clears the whole feed. Snapshots are kept so cleared chapters don't re-appear. */
export function clearLibraryUpdates(): void {
  if (feed.length === 0) return;
  feed = [];
  feedStore.save(feed);
  emit();
}

/** Marks the feed as seen up to now (clears the tab badge). */
export function markUpdatesSeen(): void {
  const newest = feed.length > 0 ? feed[0].foundAt : Date.now();
  if (meta.lastSeen >= newest) return;
  meta = { ...meta, lastSeen: newest };
  metaStore.save(meta);
  emit();
}

export function updateToManga(u: LibraryUpdate): MangaDto {
  return {
    sourceId: u.sourceId,
    url: u.mangaUrl,
    title: u.title,
    thumbnailUrl: u.thumbnailUrl,
    genres: [],
    status: 'unknown' as MangaStatus,
    initialized: false,
  };
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getFeed(): LibraryUpdate[] {
  return feed;
}

export function useLibraryUpdates(): LibraryUpdate[] {
  return useSyncExternalStore(subscribe, getFeed);
}

function getChecking(): boolean {
  return checking;
}

export function useLibraryUpdatesChecking(): boolean {
  return useSyncExternalStore(subscribe, getChecking);
}

let unseenCount = 0;
function getUnseen(): number {
  // Recompute only when the snapshot changes (cheap: feed is small and capped).
  unseenCount = feed.reduce((n, u) => (u.foundAt > meta.lastSeen ? n + 1 : n), 0);
  return unseenCount;
}

export function useUnseenUpdateCount(): number {
  return useSyncExternalStore(subscribe, getUnseen);
}
