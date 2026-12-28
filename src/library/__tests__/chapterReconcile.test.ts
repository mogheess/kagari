/**
 * When a source changes its chapter URLs, local state keyed by the old URLs
 * has to follow the new ones — otherwise a finished download looks missing and
 * asks to be downloaded again while its files still sit on disk.
 */
jest.mock('@react-native-async-storage/async-storage', () => {
  const oldUrl = '/chapter/old-1';
  const downloads = [
    {
      sourceId: 's',
      mangaUrl: '/m',
      title: 'Title',
      chapterUrl: oldUrl,
      chapterName: 'Chapter 1',
      chapterNumber: 1,
      dateUpload: 0,
      status: 'done',
      pageCount: 10,
      downloaded: 10,
      createdAt: 1,
    },
  ];
  const progress = {
    [`s\u0000${oldUrl}`]: { lastPage: 4, pageCount: 10, read: false, readAt: 100 },
  };
  const history = [
    {
      sourceId: 's',
      mangaUrl: '/other',
      title: 'Read later',
      chapterUrl: '/other/1',
      chapterName: 'Chapter 1',
      readAt: 200,
    },
    {
      sourceId: 's',
      mangaUrl: '/m',
      title: 'Title',
      chapterUrl: oldUrl,
      chapterName: 'Chapter 1',
      lastPage: 4,
      pageCount: 10,
      readAt: 100,
    },
  ];
  return {
    getItem: jest.fn(async (key: string) => {
      if (key === '@kagari/downloads/v1') return JSON.stringify(downloads);
      if (key === '@kagari/downloads/paused/v1') return JSON.stringify(false);
      if (key === '@kagari/chapterProgress/v1') return JSON.stringify(progress);
      if (key === '@kagari/history/v1') return JSON.stringify(history);
      return null;
    }),
    setItem: jest.fn(async () => undefined),
    removeItem: jest.fn(async () => undefined),
  };
});

const mockEngine = {
  migrateDownloadedChapter: jest.fn(async () => 0),
  deleteDownloadedChapter: jest.fn(async () => undefined),
  setDownloadActivity: jest.fn(async () => undefined),
  onDownloadsPauseRequested: jest.fn(() => () => {}),
};
jest.mock('../../engine', () => ({ getEngine: () => mockEngine }));

import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  getDownloadEntry,
  getDownloadedChapterUrl,
  migrateDownloadsToStorage,
  removeDownload,
} from '../downloads';
import { chapterKey, getChapterProgressSnapshot } from '../chapterProgress';
import { getHistoryEntry } from '../history';
import {
  planChapterUrlRemaps,
  reconcileChapterUrls,
  type ChapterRef,
} from '../chapterReconcile';
import type { ChapterDto } from '../../engine/types';

function chapter(url: string, name: string, chapterNumber: number, scanlator?: string): ChapterDto {
  return {
    sourceId: 's',
    mangaUrl: '/m',
    url,
    name,
    chapterNumber,
    dateUpload: 0,
    scanlator,
  };
}

function ref(over: Partial<ChapterRef> = {}): ChapterRef {
  return { url: '/old', name: 'Chapter 1', number: 1, ...over };
}

describe('planChapterUrlRemaps', () => {
  test('matches a stale URL by name and number', () => {
    const remaps = planChapterUrlRemaps([ref()], [chapter('/new-1', 'Chapter 1', 1)]);
    expect(remaps.map(r => [r.from, r.to])).toEqual([['/old', '/new-1']]);
  });

  test('falls back to a unique chapter number when the name changed', () => {
    const remaps = planChapterUrlRemaps(
      [ref({ name: 'Ch. 1' })],
      [chapter('/new-1', 'Chapter 1 - The Start', 1), chapter('/new-2', 'Chapter 2', 2)],
    );
    expect(remaps.map(r => r.to)).toEqual(['/new-1']);
  });

  test('skips ambiguous duplicate chapter numbers', () => {
    const remaps = planChapterUrlRemaps(
      [ref({ name: 'Unknown upload' })],
      [
        chapter('/new-a', 'Chapter 1', 1, 'Group A'),
        chapter('/new-b', 'Chapter 1', 1, 'Group B'),
      ],
    );
    expect(remaps).toEqual([]);
  });

  test('does not steal a chapter that already has its own download entry', () => {
    const remaps = planChapterUrlRemaps(
      [ref()],
      [chapter('/new-1', 'Chapter 1', 1)],
      new Set(['/new-1']),
    );
    expect(remaps).toEqual([]);
  });

  describe('with copies from two scan groups', () => {
    const unofficial = chapter('/new-u', 'Ch. 1', 1, 'unofficial');
    const official = chapter('/new-o', 'Ch. 1', 1, 'official');
    const old = ref({ name: 'Ch. 1', scanlator: 'unofficial' });

    test('follows the same group', () => {
      const remaps = planChapterUrlRemaps([old], [official, unofficial]);
      expect(remaps.map(r => r.to)).toEqual(['/new-u']);
    });

    test('leaves the other copy alone when the right one is already downloaded', () => {
      expect(planChapterUrlRemaps([old], [official, unofficial], new Set(['/new-u']))).toEqual([]);
    });

    test('leaves the other copy alone when the source dropped this one', () => {
      expect(planChapterUrlRemaps([old], [official])).toEqual([]);
    });

    test('skips an entry with no known group instead of taking what is left', () => {
      const unknown = ref({ name: 'Ch. 1' });
      expect(
        planChapterUrlRemaps([unknown], [official, unofficial], new Set(['/new-u'])),
      ).toEqual([]);
    });

    test('still matches when the source no longer names groups', () => {
      const remaps = planChapterUrlRemaps([old], [chapter('/new', 'Ch. 1', 1)]);
      expect(remaps.map(r => r.to)).toEqual(['/new']);
    });
  });

  test('does not map an entry whose URL is still in the source list', () => {
    const remaps = planChapterUrlRemaps(
      [ref({ url: '/new-1' })],
      [chapter('/new-1', 'Chapter 1', 1)],
    );
    expect(remaps).toEqual([]);
  });
});

describe('reconcileChapterUrls', () => {
  const chapters = [
    chapter('/chapter/new-2', 'Chapter 2', 2),
    chapter('/chapter/new-1', 'Chapter 1', 1),
  ];

  test('moves an existing download to the renamed chapter URL', async () => {
    expect(await reconcileChapterUrls('s', '/m', chapters)).toBe(1);

    expect(getDownloadEntry('s', '/chapter/old-1')).toBeUndefined();
    const entry = getDownloadEntry('s', '/chapter/new-1');
    expect(entry).toMatchObject({
      status: 'done',
      chapterName: 'Chapter 1',
      chapterNumber: 1,
      pageCount: 10,
      downloaded: 10,
    });
    // Files stay where they were downloaded; reads and deletes follow that URL.
    expect(getDownloadedChapterUrl('s', '/chapter/new-1')).toBe('/chapter/old-1');
    expect(getDownloadedChapterUrl('s', '/chapter/new-2')).toBe('/chapter/new-2');
  });

  test('moves read progress and last-read history too', async () => {
    const progress = getChapterProgressSnapshot();
    expect(progress[chapterKey('s', '/chapter/old-1')]).toBeUndefined();
    expect(progress[chapterKey('s', '/chapter/new-1')]).toMatchObject({
      lastPage: 4,
      pageCount: 10,
      read: false,
    });
    expect(getHistoryEntry('s', '/m')).toMatchObject({
      chapterUrl: '/chapter/new-1',
      chapterName: 'Chapter 1',
    });
    // Nothing was read, so the entry keeps its place behind newer ones.
    const saved = (AsyncStorage.setItem as jest.Mock).mock.calls.filter(
      ([key]) => key === '@kagari/history/v1',
    );
    expect(saved.length).toBeGreaterThan(0);
    const order = (JSON.parse(saved[saved.length - 1][1]) as { mangaUrl: string }[]).map(
      e => e.mangaUrl,
    );
    expect(order).toEqual(['/other', '/m']);
  });

  test('is a no-op once the chapter URLs have been reconciled', async () => {
    expect(await reconcileChapterUrls('s', '/m', chapters)).toBe(0);
  });

  test('migrating or removing a renamed download targets its stored files', async () => {
    expect(await migrateDownloadsToStorage()).toMatchObject({ moved: 1, failed: 0 });
    expect(mockEngine.migrateDownloadedChapter).toHaveBeenCalledWith(
      's',
      '/chapter/old-1',
      expect.objectContaining({ mangaTitle: 'Title', chapterName: 'Chapter 1' }),
    );

    removeDownload('s', '/chapter/new-1');
    expect(mockEngine.deleteDownloadedChapter).toHaveBeenCalledWith('s', '/chapter/old-1');
  });
});
