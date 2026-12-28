/**
 * Which chapters a title already had, whatever their links.
 *
 * Sources give chapters new links: MangaFire once did it to 198 chapters of one
 * title between two checks. By link alone those all look new, so the
 * new-chapter checks also remember each scan group's chapter numbers.
 * `LibraryUpdateWorker` reads the same record for the closed-app check.
 */
import { scanlatorOf } from '../utils/scanlator';
import type { ChapterDto } from '../engine/types';

/**
 * Chapter numbers by scan group, repeated for a number listed more than once.
 * Chapters without a number are held by name.
 */
export type KnownChapters = Record<string, string[]>;

const idOf = (c: ChapterDto) => (c.chapterNumber >= 0 ? String(c.chapterNumber) : c.name);
const keyOf = (group: string, id: string) => `${group}\u0000${id}`;

function tally(chapters: readonly ChapterDto[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const c of chapters) {
    const key = keyOf(scanlatorOf(c), idOf(c));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

function tallyKnown(known: KnownChapters): Map<string, number> {
  const counts = new Map<string, number>();
  for (const [group, ids] of Object.entries(known)) {
    for (const id of ids) counts.set(keyOf(group, id), (counts.get(keyOf(group, id)) ?? 0) + 1);
  }
  return counts;
}

/**
 * `known` with the listed chapters added. Nothing is taken out: a source can
 * return part of its list, and the rest would come back as new.
 */
export function rememberChapters(
  known: KnownChapters | undefined,
  listed: readonly ChapterDto[],
): KnownChapters {
  const next: KnownChapters = {};
  for (const [group, ids] of Object.entries(known ?? {})) next[group] = [...ids];
  const have = tallyKnown(next);
  for (const [key, count] of tally(listed)) {
    const split = key.indexOf('\u0000');
    const ids = (next[key.slice(0, split)] ??= []);
    for (let i = have.get(key) ?? 0; i < count; i += 1) ids.push(key.slice(split + 1));
  }
  return next;
}

/**
 * The ones among `unseen` (chapters with links not seen before) that are new,
 * not a known chapter under a new link: those that make their group list a
 * number more times than it ever did.
 */
export function onlyNewChapters(
  unseen: readonly ChapterDto[],
  listed: readonly ChapterDto[],
  known: KnownChapters,
): ChapterDto[] {
  const have = tallyKnown(known);
  const extra = tally(listed);
  for (const [key, count] of extra) extra.set(key, count - (have.get(key) ?? 0));
  return unseen.filter(c => {
    const key = keyOf(scanlatorOf(c), idOf(c));
    const left = extra.get(key) ?? 0;
    if (left <= 0) return false;
    extra.set(key, left - 1);
    return true;
  });
}
