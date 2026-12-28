import { withDroppedDownloads } from '../droppedChapters';
import type { ChapterDto } from '../../engine/types';

const chapter = (n: number, url = `/${n}`): ChapterDto => ({
  sourceId: '1',
  mangaUrl: '/m',
  url,
  name: `Ch. ${n}`,
  chapterNumber: n,
  dateUpload: 0,
});
const urls = (list: readonly ChapterDto[]) => list.map(c => c.url);

test('leaves the list alone when the source still lists every download', () => {
  const listed = [chapter(3), chapter(2), chapter(1)];
  const result = withDroppedDownloads(listed, [chapter(2)]);
  expect(result.chapters).toBe(listed);
  expect(result.dropped.size).toBe(0);
});

test('puts a dropped download back where its number belongs', () => {
  const listed = [chapter(5), chapter(4), chapter(2), chapter(1)];
  const result = withDroppedDownloads(listed, [chapter(6), chapter(4), chapter(3), chapter(0)]);
  expect(urls(result.chapters)).toEqual(['/6', '/5', '/4', '/3', '/2', '/1', '/0']);
  expect([...result.dropped]).toEqual(['/6', '/3', '/0']);
  expect(result.superseded.size).toBe(0);
});

test('lists an old copy after the one that replaced it, and says so', () => {
  const result = withDroppedDownloads([chapter(2), chapter(1)], [chapter(2, '/old-2')]);
  expect(urls(result.chapters)).toEqual(['/2', '/old-2', '/1']);
  expect([...result.superseded]).toEqual(['/old-2']);
});

test('a download without a number goes last', () => {
  const result = withDroppedDownloads([chapter(2), chapter(-1, '/extra')], [chapter(-1, '/gone')]);
  expect(urls(result.chapters)).toEqual(['/2', '/extra', '/gone']);
  expect(result.superseded.size).toBe(0);
});

test('shows the downloads when the source lists nothing', () => {
  const result = withDroppedDownloads([], [chapter(2), chapter(1)]);
  expect(urls(result.chapters)).toEqual(['/2', '/1']);
});
