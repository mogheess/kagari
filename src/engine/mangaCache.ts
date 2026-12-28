/**
 * Persistent cache for manga details and chapter lists, keyed by (sourceId, url).
 *
 * Opening a manga fetches once, then reuses the stored result on later visits —
 * within a session and across app restarts — so navigating back doesn't re-hit
 * the source. Pull-to-refresh on the detail screen calls `invalidateManga` to
 * force a fresh fetch, matching Mihon's "cached until you refresh" behaviour.
 *
 * Backed by an in-memory Map (fast, synchronous reads via `peekManga`) that is
 * mirrored to AsyncStorage. The store is an LRU bounded by recency so it can't
 * grow without limit. This is a speed cache, not offline storage (downloads
 * handle offline reading).
 *
 * It also remembers the chapters a refresh dropped from a title's list. Read
 * marks are stored by link alone, so when a source gives its chapters new links
 * that is the only record of which chapter an old link was.
 */
import { getEngine } from '.';
import { makePersistence } from '../store/persist';
import type { MangaDto, ChapterDto } from './types';

/** What it takes to recognise a chapter once its link has changed. */
export type FormerChapter = Pick<ChapterDto, 'url' | 'name' | 'chapterNumber' | 'scanlator'>;

interface CacheEntry {
  details?: MangaDto;
  chapters?: ChapterDto[];
  /** Chapters listed before that `chapters` doesn't have. */
  former?: FormerChapter[];
  cachedAt: number;
}

/** Keep the most recent N manga; older ones are pruned on persist. */
const MAX_ENTRIES = 100;
const store = makePersistence<Record<string, CacheEntry>>('@kagari/mangaCache/v1');
const cache = new Map<string, CacheEntry>();

function keyFor(sourceId: string, mangaUrl: string): string {
  return `${sourceId}\u0000${mangaUrl}`;
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersist(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const recent = [...cache.entries()]
      .sort((a, b) => b[1].cachedAt - a[1].cachedAt)
      .slice(0, MAX_ENTRIES);
    cache.clear();
    const obj: Record<string, CacheEntry> = {};
    for (const [k, v] of recent) {
      cache.set(k, v);
      obj[k] = v;
    }
    store.save(obj);
  }, 800);
}

async function hydrate(): Promise<void> {
  const stored = await store.load();
  if (stored && typeof stored === 'object') {
    for (const [k, v] of Object.entries(stored)) {
      // In-memory entries written before hydrate finished take precedence.
      if (!cache.has(k)) cache.set(k, v);
    }
  }
}

/** Synchronous read of whatever is cached right now (for instant first render). */
export function peekManga(
  sourceId: string,
  mangaUrl: string,
): { details?: MangaDto; chapters?: ChapterDto[] } {
  const hit = cache.get(keyFor(sourceId, mangaUrl));
  return { details: hit?.details, chapters: hit?.chapters };
}

/**
 * Chapters the title used to list and doesn't now: taken down, or listed under
 * a new link.
 */
export function peekFormerChapters(sourceId: string, mangaUrl: string): readonly FormerChapter[] {
  return cache.get(keyFor(sourceId, mangaUrl))?.former ?? [];
}

/** Forgets the former chapters `keep` turns down, so they don't pile up. */
export function pruneFormerChapters(
  sourceId: string,
  mangaUrl: string,
  keep: (chapter: FormerChapter) => boolean,
): void {
  const key = keyFor(sourceId, mangaUrl);
  const hit = cache.get(key);
  if (!hit?.former) return;
  const former = hit.former.filter(keep);
  if (former.length === hit.former.length) return;
  cache.set(key, { ...hit, former: former.length > 0 ? former : undefined });
  schedulePersist();
}

/** The former chapters once `listed` takes the place of what `hit` holds. */
function formerAfter(
  hit: CacheEntry | undefined,
  listed: readonly ChapterDto[],
): FormerChapter[] | undefined {
  const seen = new Set(listed.map(c => c.url));
  const former: FormerChapter[] = [];
  for (const c of [...(hit?.chapters ?? []), ...(hit?.former ?? [])]) {
    if (seen.has(c.url)) continue;
    seen.add(c.url);
    former.push({
      url: c.url,
      name: c.name,
      chapterNumber: c.chapterNumber,
      scanlator: c.scanlator,
    });
  }
  return former.length > 0 ? former : undefined;
}

/**
 * Seeds the cache without a network round trip. Used where details and chapters
 * are already in hand — a restored backup, or a test.
 */
export function primeMangaCache(
  sourceId: string,
  mangaUrl: string,
  details?: MangaDto,
  chapters?: ChapterDto[],
): void {
  const key = keyFor(sourceId, mangaUrl);
  cache.set(key, { ...cache.get(key), details, chapters, cachedAt: Date.now() });
  schedulePersist();
}

/**
 * The memo to hand a source: whatever the caller knows (a browse result, a
 * favourite) or, failing that, what an earlier details fetch stored.
 */
function memoFor(key: string, given?: string): string | undefined {
  return given ?? cache.get(key)?.details?.memo;
}

export async function loadMangaDetails(
  sourceId: string,
  mangaUrl: string,
  memo?: string,
): Promise<MangaDto> {
  await hydrated;
  const key = keyFor(sourceId, mangaUrl);
  const hit = cache.get(key);
  if (hit?.details) return hit.details;
  const details = await getEngine().getMangaDetails(sourceId, mangaUrl, memoFor(key, memo));
  cache.set(key, { ...cache.get(key), details, cachedAt: Date.now() });
  schedulePersist();
  return details;
}

export async function loadChapters(
  sourceId: string,
  mangaUrl: string,
  memo?: string,
): Promise<ChapterDto[]> {
  // Fetching before the stored list is read would replace it unseen, and with
  // it the only record of the old links.
  await hydrated;
  const key = keyFor(sourceId, mangaUrl);
  const hit = cache.get(key);
  if (hit?.chapters) return hit.chapters;
  const chapters = await getEngine().getChapters(sourceId, mangaUrl, memoFor(key, memo));
  const before = cache.get(key);
  cache.set(key, {
    ...before,
    chapters,
    former: formerAfter(before, chapters),
    cachedAt: Date.now(),
  });
  schedulePersist();
  return chapters;
}

/**
 * Drops the cached details + chapters so the next load re-fetches from source.
 * The old links stay on record, for as long as that takes to succeed.
 */
export function invalidateManga(sourceId: string, mangaUrl: string): void {
  const key = keyFor(sourceId, mangaUrl);
  const former = formerAfter(cache.get(key), []);
  if (former) cache.set(key, { former, cachedAt: Date.now() });
  else cache.delete(key);
  schedulePersist();
}

const hydrated = hydrate();
