/**
 * Sources sometimes change the URLs they use for chapters — an extension update
 * that renames chapter ids (MangaFire did this) leaves every local download,
 * read flag and last-read pointer keyed by the old URL. Match those stale
 * entries to the title's current chapter list by chapter identity (number and
 * name) and carry the local state over, so existing downloads stay readable
 * instead of making the user download everything again.
 *
 * Read flags hold nothing but the URL, so the chapter behind an old one comes
 * from the list the title had before (`peekFormerChapters`).
 */
import type { ChapterDto } from '../engine/types';
import { peekFormerChapters, pruneFormerChapters } from '../engine/mangaCache';
import { cleanScanlator } from '../utils/scanlator';
import {
  chapterNumberFromName,
  getDownloads,
  remapDownloadedChapters,
  whenDownloadsHydrated,
  type DownloadEntry,
} from './downloads';
import {
  chapterKey,
  getChapterProgressSnapshot,
  remapChapterProgress,
  whenChapterProgressHydrated,
} from './chapterProgress';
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

/** A listed chapter with what it's compared by, worked out once for all refs. */
interface Candidate {
  chapter: ChapterDto;
  number: number;
  name: string;
  group: string;
}

function pickCandidate(ref: ChapterRef, candidates: readonly Candidate[]): ChapterDto | undefined {
  // Another group's copy of a chapter is a different chapter, even when it's
  // the only one left with that number. Groups only rule a chapter out when
  // both sides name one.
  const group = normalizeScanlator(ref.scanlator);
  const name = normalizeName(ref.name);
  const sameGroupOrUnknown = (c: Candidate): boolean => !group || !c.group || c.group === group;
  const sameNumberOrUnknown = (c: Candidate): boolean =>
    ref.number < 0 || c.number < 0 || c.number === ref.number;

  const byName = candidates.filter(
    c => sameNumberOrUnknown(c) && c.name === name && sameGroupOrUnknown(c),
  );
  if (byName.length === 1) return byName[0].chapter;
  if (byName.length > 1) {
    const narrowed = byName.filter(c => c.group === group);
    if (narrowed.length === 1) return narrowed[0].chapter;
  }

  if (ref.number >= 0) {
    const byNumber = candidates.filter(c => c.number === ref.number && sameGroupOrUnknown(c));
    if (byNumber.length === 1) return byNumber[0].chapter;
    if (byNumber.length > 1) {
      const narrowed = byNumber.filter(c => c.group === group);
      if (narrowed.length === 1) return narrowed[0].chapter;
    }
  }
  return undefined;
}

/**
 * Matches stale local entries to current chapters. A chapter only matches by
 * name/number when there's exactly one plausible candidate; ambiguous matches
 * are skipped rather than misattributing a download or read state.
 */
function matchStaleRefs(
  refs: readonly ChapterRef[],
  chapters: readonly ChapterDto[],
): ChapterUrlRemap[] {
  if (refs.length === 0) return [];
  const liveUrls = new Set(chapters.map(c => c.url));
  const candidates = chapters.map(chapter => ({
    chapter,
    number: chapterNumber(chapter),
    name: normalizeName(chapter.name),
    group: normalizeScanlator(chapter.scanlator),
  }));
  const remaps: ChapterUrlRemap[] = [];
  const seen = new Set<string>();
  for (const ref of refs) {
    if (liveUrls.has(ref.url) || seen.has(ref.url)) continue;
    seen.add(ref.url);
    const chapter = pickCandidate(ref, candidates);
    if (chapter) remaps.push({ from: ref.url, to: chapter.url, chapter });
  }
  return remaps;
}

/**
 * The matches for entries a chapter can only have one of, such as a download.
 * Chapters in `claimedUrls` still count as candidates: leaving them out made
 * another group's copy look like the only match once the right one was
 * downloaded.
 */
export function planChapterUrlRemaps(
  refs: readonly ChapterRef[],
  chapters: readonly ChapterDto[],
  claimedUrls: ReadonlySet<string> = new Set(),
): ChapterUrlRemap[] {
  const taken = new Set(claimedUrls);
  return matchStaleRefs(refs, chapters).filter(({ to }) => {
    if (taken.has(to)) return false;
    taken.add(to);
    return true;
  });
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
  const former = new Map<string, ChapterRef>();
  for (const c of peekFormerChapters(sourceId, mangaUrl)) {
    if (liveUrls.has(c.url)) continue;
    former.set(c.url, {
      url: c.url,
      name: c.name,
      number: numberFor(c.name, c.chapterNumber),
      scanlator: c.scanlator,
    });
  }

  const titleDownloads = getDownloads().filter(
    e => e.sourceId === sourceId && e.mangaUrl === mangaUrl,
  );
  // Never move an in-flight download out from under its worker.
  const downloadRefs = titleDownloads
    .filter(e => !liveUrls.has(e.chapterUrl) && e.status !== 'downloading')
    .map(e => former.get(e.chapterUrl) ?? downloadRef(e));
  const downloadRemaps = planChapterUrlRemaps(
    downloadRefs,
    chapters,
    new Set(titleDownloads.map(e => e.chapterUrl)),
  );

  const markRefs = [...downloadRefs];
  const history = getHistoryEntry(sourceId, mangaUrl);
  if (history && !liveUrls.has(history.chapterUrl)) {
    // History doesn't keep the scan group, so the old list knows better.
    markRefs.push(
      former.get(history.chapterUrl) ?? {
        url: history.chapterUrl,
        name: history.chapterName,
        number: chapterNumberFromName(history.chapterName),
      },
    );
  }
  const progress = getChapterProgressSnapshot();
  const hasProgress = (url: string) => progress[chapterKey(sourceId, url)] != null;
  for (const ref of former.values()) if (hasProgress(ref.url)) markRefs.push(ref);
  // Unlike a download, marks can join the ones a chapter already has: the
  // furthest wins, so a chapter with its own download still gets them.
  const markRemaps = matchStaleRefs(markRefs, chapters);

  remapDownloadedChapters(
    sourceId,
    mangaUrl,
    downloadRemaps.map(r => ({ from: r.from, chapter: r.chapter })),
  );
  remapChapterProgress(
    sourceId,
    markRemaps.map(r => ({ from: r.from, to: r.to })),
  );
  remapHistoryChapter(
    sourceId,
    mangaUrl,
    markRemaps.map(r => ({ from: r.from, to: r.to, name: r.chapter.name })),
  );
  // What's left has marks but no chapter to give them to yet. The source may
  // still list it again, under another link.
  const left = getChapterProgressSnapshot();
  pruneFormerChapters(sourceId, mangaUrl, c => left[chapterKey(sourceId, c.url)] != null);
  return markRemaps.length;
}
