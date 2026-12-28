/**
 * Sources sometimes change the URLs they use for chapters — an extension update
 * that renames chapter ids (MangaFire did this) leaves every local download,
 * read flag and last-read pointer keyed by the old URL. Match those stale
 * entries to the title's current chapter list by chapter identity (number and
 * name) and carry the local state over, so existing downloads stay readable
 * instead of making the user download everything again.
 */
import type { ChapterDto } from '../engine/types';
import { cleanScanlator } from '../utils/scanlator';
import {
  chapterNumberFromName,
  getDownloads,
  remapDownloadedChapters,
  whenDownloadsHydrated,
  type DownloadEntry,
} from './downloads';
import { remapChapterProgress, whenChapterProgressHydrated } from './chapterProgress';
import {
  getHistoryEntry,
  remapHistoryChapter,
  whenHistoryHydrated,
} from './history';

export interface ChapterRef {
  url: string;
  name: string;
  number: number;
  scanlator?: string;
}

export interface ChapterUrlRemap {
  from: string;
  to: string;
  chapter: ChapterDto;
}

function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

function normalizeScanlator(scanlator?: string): string {
  return cleanScanlator(scanlator).toLowerCase();
}

function chapterNumber(chapter: ChapterDto): number {
  return chapter.chapterNumber >= 0 ? chapter.chapterNumber : chapterNumberFromName(chapter.name);
}

function numberFor(name: string, number?: number): number {
  return number != null && number >= 0 ? number : chapterNumberFromName(name);
}

function pickCandidate(ref: ChapterRef, chapters: readonly ChapterDto[]): ChapterDto | undefined {
  // Another group's copy of a chapter is a different chapter, even when it's
  // the only one left with that number. Groups only rule a chapter out when
  // both sides name one.
  const group = normalizeScanlator(ref.scanlator);
  const sameGroupOrUnknown = (chapter: ChapterDto): boolean => {
    const other = normalizeScanlator(chapter.scanlator);
    return !group || !other || other === group;
  };
  const sameNumberOrUnknown = (chapter: ChapterDto): boolean => {
    const n = chapterNumber(chapter);
    return ref.number < 0 || n < 0 || n === ref.number;
  };

  const byName = chapters.filter(
    chapter =>
      sameNumberOrUnknown(chapter) &&
      normalizeName(chapter.name) === normalizeName(ref.name) &&
      sameGroupOrUnknown(chapter),
  );
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) {
    const narrowed = byName.filter(c => normalizeScanlator(c.scanlator) === group);
    if (narrowed.length === 1) return narrowed[0];
  }

  if (ref.number >= 0) {
    const byNumber = chapters.filter(
      chapter => chapterNumber(chapter) === ref.number && sameGroupOrUnknown(chapter),
    );
    if (byNumber.length === 1) return byNumber[0];
    if (byNumber.length > 1) {
      const narrowed = byNumber.filter(c => normalizeScanlator(c.scanlator) === group);
      if (narrowed.length === 1) return narrowed[0];
    }
  }
  return undefined;
}

/**
 * Matches stale local entries to current chapters. A chapter only matches by
 * name/number when there's exactly one plausible candidate; ambiguous matches
 * are skipped rather than misattributing a download or read state. Chapters in
 * `claimedUrls` still count as candidates: leaving them out made another
 * group's copy look like the only match once the right one was downloaded.
 */
export function planChapterUrlRemaps(
  refs: readonly ChapterRef[],
  chapters: readonly ChapterDto[],
  claimedUrls: ReadonlySet<string> = new Set(),
): ChapterUrlRemap[] {
  if (chapters.length === 0) return [];
  const liveUrls = new Set(chapters.map(c => c.url));
  const taken = new Set(claimedUrls);
  const remaps: ChapterUrlRemap[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    if (liveUrls.has(ref.url) || seen.has(ref.url)) continue;
    seen.add(ref.url);
    const chapter = pickCandidate(ref, chapters);
    if (!chapter || taken.has(chapter.url)) continue;
    taken.add(chapter.url);
    remaps.push({ from: ref.url, to: chapter.url, chapter });
  }
  return remaps;
}

function downloadRef(entry: DownloadEntry): ChapterRef {
  return {
    url: entry.chapterUrl,
    name: entry.chapterName,
    number: numberFor(entry.chapterName, entry.chapterNumber),
    scanlator: entry.scanlator,
  };
}

/**
 * Reconciles a title's local downloads, read progress and history against its
 * freshly fetched chapter list. Returns how many stale URLs were mapped.
 */
export async function reconcileChapterUrls(
  sourceId: string,
  mangaUrl: string,
  chapters: readonly ChapterDto[],
): Promise<number> {
  if (chapters.length === 0) return 0;
  await Promise.all([
    whenDownloadsHydrated(),
    whenChapterProgressHydrated(),
    whenHistoryHydrated(),
  ]);

  const liveUrls = new Set(chapters.map(c => c.url));
  const titleDownloads = getDownloads().filter(
    e => e.sourceId === sourceId && e.mangaUrl === mangaUrl,
  );
  // Never move an in-flight download out from under its worker.
  const staleDownloads = titleDownloads.filter(
    e => !liveUrls.has(e.chapterUrl) && e.status !== 'downloading',
  );
  const history = getHistoryEntry(sourceId, mangaUrl);
  const staleHistory = history && !liveUrls.has(history.chapterUrl) ? history : undefined;
  if (staleDownloads.length === 0 && !staleHistory) return 0;

  const refs = new Map<string, ChapterRef>();
  for (const entry of staleDownloads) refs.set(entry.chapterUrl, downloadRef(entry));
  if (staleHistory && !refs.has(staleHistory.chapterUrl)) {
    refs.set(staleHistory.chapterUrl, {
      url: staleHistory.chapterUrl,
      name: staleHistory.chapterName,
      number: chapterNumberFromName(staleHistory.chapterName),
    });
  }

  const remaps = planChapterUrlRemaps(
    [...refs.values()],
    chapters,
    new Set(titleDownloads.map(e => e.chapterUrl)),
  );
  if (remaps.length === 0) return 0;

  remapDownloadedChapters(
    sourceId,
    mangaUrl,
    remaps.map(r => ({ from: r.from, chapter: r.chapter })),
  );
  remapChapterProgress(
    sourceId,
    remaps.map(r => ({ from: r.from, to: r.to })),
  );
  remapHistoryChapter(
    sourceId,
    mangaUrl,
    remaps.map(r => ({ from: r.from, to: r.to, name: r.chapter.name })),
  );
  return remaps.length;
}
