/**
 * Downloaded chapters the source has stopped listing.
 *
 * Sources take chapters down, and list replacements under new links. The
 * download is still on the phone, so the title page keeps a row for it: that's
 * the only place it can be read or deleted.
 */
import type { ChapterDto } from '../engine/types';

export interface ChaptersWithDropped {
  /** The source's list with the dropped downloads put back in place. */
  chapters: ChapterDto[];
  /** Urls of the chapters that are only on the phone. */
  dropped: ReadonlySet<string>;
  /** The dropped ones whose number the source still lists, from any group. */
  superseded: ReadonlySet<string>;
}

const NONE: ReadonlySet<string> = new Set();

/** Both lists are newest first. */
export function withDroppedDownloads(
  listed: ChapterDto[],
  downloaded: readonly ChapterDto[],
): ChaptersWithDropped {
  const urls = new Set(listed.map(c => c.url));
  const missing = downloaded.filter(c => !urls.has(c.url));
  if (missing.length === 0) return { chapters: listed, dropped: NONE, superseded: NONE };

  const numbers = new Set(listed.map(c => c.chapterNumber).filter(n => n >= 0));
  const chapters = [...listed];
  for (const chapter of missing) {
    // After the listed copies of the same number, before the first lower one.
    const at =
      chapter.chapterNumber >= 0
        ? chapters.findIndex(c => c.chapterNumber >= 0 && c.chapterNumber < chapter.chapterNumber)
        : -1;
    chapters.splice(at < 0 ? chapters.length : at, 0, chapter);
  }
  return {
    chapters,
    dropped: new Set(missing.map(c => c.url)),
    superseded: new Set(missing.filter(c => numbers.has(c.chapterNumber)).map(c => c.url)),
  };
}
