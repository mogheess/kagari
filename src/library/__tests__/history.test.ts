jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
}));

import { getHistoryEntry, recordProgress, recordRead } from '../history';
import type { ChapterDto, MangaDto } from '../../engine/types';

const manga: MangaDto = {
  sourceId: 's',
  url: '/m',
  title: 'Title',
  genres: [],
  status: 'unknown',
  initialized: false,
};

function chapter(n: number): ChapterDto {
  return { sourceId: 's', mangaUrl: '/m', url: `/m/${n}`, name: `Ch. ${n}`, chapterNumber: n, dateUpload: 0 };
}

describe('recordProgress', () => {
  test('keeps the furthest page of the same chapter', () => {
    recordRead(manga, chapter(1));
    recordProgress('s', '/m', 30, 40, chapter(1));
    recordProgress('s', '/m', 12, 40, chapter(1));
    expect(getHistoryEntry('s', '/m')).toMatchObject({ chapterUrl: '/m/1', lastPage: 30, pageCount: 40 });
  });

  test('moves the entry to the chapter the reader ran on into', () => {
    recordRead(manga, chapter(1));
    recordProgress('s', '/m', 40, 40, chapter(1));
    recordProgress('s', '/m', 3, 25, chapter(2));
    expect(getHistoryEntry('s', '/m')).toMatchObject({
      chapterUrl: '/m/2',
      chapterName: 'Ch. 2',
      lastPage: 3,
      pageCount: 25,
    });
  });
});
