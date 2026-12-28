import { onlyNewChapters, rememberChapters } from '../knownChapters';
import type { ChapterDto } from '../../engine/types';

const chapter = (n: number, url: string, scanlator?: string, name = `Ch. ${n}`): ChapterDto => ({
  sourceId: '1',
  mangaUrl: '/m',
  url,
  name,
  chapterNumber: n,
  dateUpload: 0,
  scanlator,
});
const urls = (list: readonly ChapterDto[]) => list.map(c => c.url);

test('a known chapter under a new link is not new; one with a new number is', () => {
  const known = rememberChapters(undefined, [chapter(2.5, '/a'), chapter(1, '/b')]);
  const listed = [chapter(3, '/c'), chapter(2.5, '/a2'), chapter(1, '/b')];
  expect(urls(onlyNewChapters(listed.slice(0, 2), listed, known))).toEqual(['/c']);
});

test('the same number from another scan group is new', () => {
  const known = rememberChapters(undefined, [chapter(1, '/u', 'unofficial')]);
  const listed = [chapter(1, '/o', 'official'), chapter(1, '/u2', 'unofficial')];
  expect(urls(onlyNewChapters(listed, listed, known))).toEqual(['/o']);
});

test('a second part under a number the group already had is new', () => {
  const known = rememberChapters(undefined, [chapter(1, '/part-1')]);
  const listed = [chapter(1, '/part-2'), chapter(1, '/part-1')];
  expect(urls(onlyNewChapters([listed[0]], listed, known))).toEqual(['/part-2']);
  expect(rememberChapters(known, listed)).toEqual({ '': ['1', '1'] });
});

test('chapters without a number go by name', () => {
  const known = rememberChapters(undefined, [chapter(-1, '/x', undefined, 'Extra')]);
  const listed = [chapter(-1, '/x2', undefined, 'Extra'), chapter(-1, '/y', undefined, 'Epilogue')];
  expect(urls(onlyNewChapters(listed, listed, known))).toEqual(['/y']);
});

test('a partial list takes nothing out', () => {
  const known = rememberChapters(undefined, [chapter(2, '/b', 'g'), chapter(1, '/a', 'g')]);
  expect(rememberChapters(known, [chapter(1, '/a', 'g')])).toEqual(known);
});
