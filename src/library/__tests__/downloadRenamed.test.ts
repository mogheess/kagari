/**
 * A chapter the source renamed part-way through its download carries on with
 * the pages it has. They stay stored under the old link, so every call that
 * touches files has to use that one.
 */
import {
  enqueueDownload,
  enqueueDownloads,
  getDownloadEntry,
  pauseDownloads,
  remapDownloadedChapters,
  removeDownload,
  resumeDownloads,
  whenDownloadsHydrated,
} from '../downloads';
import type { ChapterDto, MangaDto, PageDto } from '../../engine/types';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(() => Promise.resolve(null)),
  setItem: jest.fn(() => Promise.resolve()),
}));

let mockFail = false;
let mockPageCount = 6;
const mockEngine = {
  downloadPage: jest.fn(async (_sourceId: string, _url: string, page: PageDto) => {
    if (mockFail && page.index >= 2) throw new Error('HTTP 500');
    return 'file:///x';
  }),
  deleteDownloadedChapter: jest.fn(async (_sourceId: string, _url: string) => undefined),
  setDownloadActivity: jest.fn(() => Promise.resolve()),
  onDownloadsPauseRequested: jest.fn(() => () => {}),
};
jest.mock('../../engine', () => ({ getEngine: () => mockEngine }));
jest.mock('../../engine/pageCache', () => ({
  loadPages: jest.fn(async () =>
    Array.from({ length: mockPageCount }, (_, index) => ({ index, imageUrl: `https://x/${index}` })),
  ),
}));

const manga: MangaDto = {
  sourceId: '1',
  url: '/m',
  title: 'Title',
  genres: [],
  status: 'ongoing',
  initialized: true,
};
const chapter = (url: string): ChapterDto => ({
  sourceId: '1',
  mangaUrl: '/m',
  url,
  name: 'Chapter 1',
  chapterNumber: 1,
  dateUpload: 0,
});
const idle = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise<void>(resolve => setImmediate(() => resolve()));
};
const urlsUsed = (fn: jest.Mock) => [...new Set(fn.mock.calls.map(c => c[1]))];

/** Leaves `/old` failed with some pages saved, then renames it to `/new`. */
async function failThenRename(): Promise<void> {
  mockFail = true;
  mockPageCount = 6;
  enqueueDownload(manga, chapter('/old'));
  await idle();
  expect(getDownloadEntry('1', '/old')?.status).toBe('error');
  remapDownloadedChapters('1', '/m', [{ from: '/old', chapter: chapter('/new') }]);
  mockFail = false;
  mockEngine.downloadPage.mockClear();
  mockEngine.deleteDownloadedChapter.mockClear();
}

beforeAll(() => whenDownloadsHydrated());
afterEach(async () => {
  removeDownload('1', '/new');
  await idle();
});

test('carries on where the old link stored its pages', async () => {
  await failThenRename();
  enqueueDownloads(manga, [chapter('/new')]);
  await idle();
  expect(getDownloadEntry('1', '/new')).toMatchObject({ status: 'done', storageUrl: '/old' });
  expect(urlsUsed(mockEngine.downloadPage)).toEqual(['/old']);
  expect(mockEngine.deleteDownloadedChapter).not.toHaveBeenCalled();
});

test('starts clean when the renamed chapter has a different number of pages', async () => {
  await failThenRename();
  mockPageCount = 8;
  enqueueDownload(manga, chapter('/new'));
  await idle();
  expect(urlsUsed(mockEngine.deleteDownloadedChapter)).toEqual(['/old']);
  expect(getDownloadEntry('1', '/new')).toMatchObject({ status: 'done', pageCount: 8 });
});

test('removing it deletes the pages under the old link', async () => {
  await failThenRename();
  removeDownload('1', '/new');
  expect(urlsUsed(mockEngine.deleteDownloadedChapter)).toEqual(['/old']);
});

test('a chapter still waiting its turn just takes the new link', async () => {
  pauseDownloads();
  enqueueDownload(manga, chapter('/old'));
  remapDownloadedChapters('1', '/m', [{ from: '/old', chapter: chapter('/new') }]);
  expect(getDownloadEntry('1', '/new')?.storageUrl).toBeUndefined();
  mockEngine.downloadPage.mockClear();
  resumeDownloads();
  await idle();
  expect(urlsUsed(mockEngine.downloadPage)).toEqual(['/new']);
});
