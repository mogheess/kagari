/**
 * Read marks are stored by chapter link alone. When a source gives a title's
 * chapters new links, they have to follow, for chapters that were only read as
 * much as for downloaded ones. These go through the same steps as the title
 * page: load the list, refresh it, reconcile.
 */
jest.mock('@react-native-async-storage/async-storage', () => {
  const stored = {
    's\u0000/stored': {
      chapters: [
        { sourceId: 's', mangaUrl: '/stored', url: '/kept', name: 'Ch. 1', chapterNumber: 1, dateUpload: 0 },
      ],
      cachedAt: 1,
    },
  };
  return {
    getItem: jest.fn(async (key: string) =>
      key === '@kagari/mangaCache/v1' ? JSON.stringify(stored) : null,
    ),
    setItem: jest.fn(async () => undefined),
    removeItem: jest.fn(async () => undefined),
  };
});

const mockEngine = {
  getChapters: jest.fn(),
  exportMihonBackup: jest.fn(async (_request: unknown, fileName: string) => ({ uri: 'file://b', fileName })),
  shareBackup: jest.fn(async () => undefined),
  setDownloadActivity: jest.fn(async () => undefined),
  onDownloadsPauseRequested: jest.fn(() => () => {}),
};
jest.mock('../../engine', () => ({ getEngine: () => mockEngine }));

import { invalidateManga, loadChapters } from '../../engine/mangaCache';
import {
  chapterKey,
  getChapterProgressSnapshot,
  recordChapterProgress,
  setChaptersRead,
} from '../chapterProgress';
import { reconcileChapterUrls } from '../chapterReconcile';
import { enqueueDownload, getDownloadEntry } from '../downloads';
import { toggleFavorite } from '../favorites';
import { getHistoryEntry, recordRead } from '../history';
import { exportMihonBackup } from '../mihonExport';
import type { ChapterDto, MangaDto } from '../../engine/types';

// Before anything stored has been read back, as on a cold start.
const loadedOnStart = loadChapters('s', '/stored');

let mangaUrl = '';
let titles = 0;
beforeEach(() => {
  titles += 1;
  mangaUrl = `/m${titles}`;
});

function chapter(id: string, chapterNumber: number, scanlator?: string): ChapterDto {
  return {
    sourceId: 's',
    mangaUrl,
    url: `${mangaUrl}/${id}`,
    name: `Ch. ${chapterNumber}`,
    chapterNumber,
    dateUpload: 0,
    scanlator,
  };
}

const manga = (): MangaDto => ({
  sourceId: 's',
  url: mangaUrl,
  title: 'Title',
  genres: [],
  status: 'ongoing',
  initialized: true,
});

const open = async (chapters: ChapterDto[]) => {
  mockEngine.getChapters.mockResolvedValueOnce(chapters);
  await reconcileChapterUrls('s', mangaUrl, await loadChapters('s', mangaUrl));
};
const refresh = (chapters: ChapterDto[]) => {
  invalidateManga('s', mangaUrl);
  return open(chapters);
};
const read = (...chapters: ChapterDto[]) => setChaptersRead('s', chapters.map(c => c.url), true);
const marks = (c: ChapterDto) => getChapterProgressSnapshot()[chapterKey('s', c.url)];

test('a read chapter that was never downloaded stays read', async () => {
  const old = [chapter('old-3', 3), chapter('old-2', 2), chapter('old-1', 1)];
  await open(old);
  read(old[1], old[2]);

  const now = [chapter('new-3', 3), chapter('new-2', 2), chapter('new-1', 1)];
  await refresh(now);

  expect(now.map(c => !!marks(c)?.read)).toEqual([false, true, true]);
  expect(old.map(marks)).toEqual([undefined, undefined, undefined]);
});

test('a half-read chapter keeps its page', async () => {
  const old = chapter('old-1', 1);
  await open([old]);
  recordChapterProgress('s', old.url, 7, 20);

  const now = chapter('new-1', 1);
  await refresh([now]);

  expect(marks(now)).toMatchObject({ lastPage: 7, pageCount: 20, read: false });
});

test('what was read under the new link already is never set back', async () => {
  const old = [chapter('old-2', 2), chapter('old-1', 1)];
  await open(old);
  recordChapterProgress('s', old[0].url, 3, 20);
  recordChapterProgress('s', old[1].url, 3, 20);

  const now = [chapter('new-2', 2), chapter('new-1', 1)];
  recordChapterProgress('s', now[0].url, 9, 20);
  recordChapterProgress('s', now[1].url, 20, 20);
  await refresh(now);

  expect(marks(now[0])).toMatchObject({ lastPage: 9, read: false });
  expect(marks(now[1])).toMatchObject({ lastPage: 20, read: true });
});

describe('with copies from two scan groups', () => {
  test('marks and History follow their own group', async () => {
    const oldA = chapter('old-a', 1, 'Group A');
    const oldB = chapter('old-b', 1, 'Group B');
    await open([oldA, oldB]);
    read(oldB);
    recordRead(manga(), oldB);

    const newA = chapter('new-a', 1, 'Group A');
    const newB = chapter('new-b', 1, 'Group B');
    await refresh([newA, newB]);

    expect(marks(newA)).toBeUndefined();
    expect(marks(newB)?.read).toBe(true);
    expect(getHistoryEntry('s', mangaUrl)?.chapterUrl).toBe(newB.url);
  });

  test("a dropped copy's marks don't go to the other group's", async () => {
    const oldA = chapter('old-a', 1, 'Group A');
    const oldB = chapter('old-b', 1, 'Group B');
    await open([oldA, oldB]);
    read(oldB);
    recordRead(manga(), oldB);
    recordChapterProgress('s', oldA.url, 2, 20);

    const newA = chapter('new-a', 1, 'Group A');
    await refresh([newA]);

    expect(marks(newA)).toMatchObject({ lastPage: 2, read: false });
    expect(marks(oldB)?.read).toBe(true);
    expect(getHistoryEntry('s', mangaUrl)?.chapterUrl).toBe(oldB.url);
  });

  test("marks stay put when the old copy's group isn't known", async () => {
    const old = chapter('old', 1);
    await open([old]);
    read(old);

    const now = [chapter('new-a', 1, 'Group A'), chapter('new-b', 1, 'Group B')];
    await refresh(now);

    expect(now.map(marks)).toEqual([undefined, undefined]);
    expect(marks(old)?.read).toBe(true);
  });
});

test('marks reach a chapter that has its own download already', async () => {
  const old = chapter('old-1', 1);
  const now = chapter('new-1', 1);
  await open([old]);
  read(old);
  for (const c of [old, now]) {
    enqueueDownload(manga(), c);
    // There are no pages to be had here, so each one ends up failed.
    while (getDownloadEntry('s', c.url)?.status !== 'error') {
      await new Promise<void>(resolve => setTimeout(resolve, 1));
    }
  }

  await refresh([now]);

  expect(marks(now)?.read).toBe(true);
  expect(getDownloadEntry('s', old.url)).toBeDefined();
});

test('a chapter the source dropped keeps its marks until it is listed again', async () => {
  const old = [chapter('old-2', 2), chapter('old-1', 1)];
  await open(old);
  read(...old);

  await refresh([old[1]]);
  expect(old.map(c => marks(c)?.read)).toEqual([true, true]);

  const back = chapter('new-2', 2);
  await refresh([back, old[1]]);
  expect(marks(back)?.read).toBe(true);
  expect(marks(old[1])?.read).toBe(true);
});

test('marks survive refreshes that fail or come back empty', async () => {
  const old = chapter('old-1', 1);
  await open([old]);
  read(old);

  invalidateManga('s', mangaUrl);
  mockEngine.getChapters.mockRejectedValueOnce(new Error('offline'));
  await expect(loadChapters('s', mangaUrl)).rejects.toThrow('offline');
  await refresh([]);

  const now = chapter('new-1', 1);
  await refresh([now]);
  expect(marks(now)?.read).toBe(true);
});

test('a backup finds the marks when the list was refreshed without the title page', async () => {
  const old = chapter('old-1', 1);
  await open([old]);
  toggleFavorite(manga());
  read(old);

  // Pulled to refresh, then left before the list arrived.
  invalidateManga('s', mangaUrl);
  const now = chapter('new-1', 1);
  mockEngine.getChapters.mockResolvedValueOnce([now]);
  await exportMihonBackup();

  expect(mockEngine.exportMihonBackup).toHaveBeenCalledWith(
    expect.objectContaining({
      manga: [
        expect.objectContaining({ chapters: [expect.objectContaining({ url: now.url, read: true })] }),
      ],
    }),
    expect.any(String),
  );
});

test('the stored list is read before a new one is fetched', async () => {
  expect((await loadedOnStart).map(c => c.url)).toEqual(['/kept']);
  expect(mockEngine.getChapters).not.toHaveBeenCalledWith('s', '/stored', undefined);
});
