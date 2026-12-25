jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
}));

let mockFavorites = [
  { sourceId: '1', url: '/m', title: 'Title', categoryIds: [] },
];
jest.mock('../favorites', () => ({
  getFavorites: () => mockFavorites,
  subscribeFavorites: () => () => {},
  favoritesHydrated: () => true,
}));

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import {
  checkLibraryUpdates,
  clearLibraryUpdates,
  mergeBackgroundUpdates,
  useLibraryUpdates,
  type LibraryUpdate,
} from '../libraryUpdates';
import type { BackgroundInboxDto, ChapterDto, Engine } from '../../engine/types';

let inbox: BackgroundInboxDto = { updates: [], snapshots: {} };
let chaptersByUrl: Record<string, ChapterDto[]> = {};
let deferred: Record<string, ((chapters: ChapterDto[]) => void) | undefined> = {};
let useDeferred = false;
let mockNow = 0;

const engine = {
  getChapters: async (_sourceId: string, url: string) => {
    if (useDeferred) {
      return new Promise<ChapterDto[]>(resolve => {
        deferred[url] = resolve;
      });
    }
    return chaptersByUrl[url] ?? [];
  },
  takeBackgroundUpdates: async () => inbox,
} as unknown as Engine;

function chapter(mangaUrl: string, n: number): ChapterDto {
  return {
    sourceId: '1',
    mangaUrl,
    url: `${mangaUrl}/${n}`,
    name: `Ch. ${n}`,
    chapterNumber: n,
    dateUpload: n,
  };
}

let feed: LibraryUpdate[] = [];
function Probe() {
  feed = useLibraryUpdates();
  return null;
}

const settle = () => new Promise<void>(resolve => setImmediate(() => resolve()));

test('background entries from different days load newest first', async () => {
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = TestRenderer.create(<Probe />);
    await settle();
  });

  inbox = {
    updates: [
      {
        sourceId: '1',
        mangaUrl: '/m',
        title: 'Title',
        newCount: 1,
        latestChapterName: 'Ch. 1',
        latestChapterUrl: '/m/1',
        foundAt: 1000,
      },
      {
        sourceId: '1',
        mangaUrl: '/m',
        title: 'Title',
        newCount: 1,
        latestChapterName: 'Ch. 2',
        latestChapterUrl: '/m/2',
        foundAt: 2000,
      },
    ],
    snapshots: {},
  };

  await act(() => mergeBackgroundUpdates(engine));

  expect(feed.map(u => u.latestChapterUrl)).toEqual(['/m/2', '/m/1']);

  act(() => renderer?.unmount());
});

test('scan results are ordered by found time, not worker finish order', async () => {
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = TestRenderer.create(<Probe />);
    await settle();
  });
  act(() => clearLibraryUpdates());

  mockFavorites = [
    { sourceId: '1', url: '/a', title: 'A', categoryIds: [] },
    { sourceId: '1', url: '/b', title: 'B', categoryIds: [] },
  ];
  chaptersByUrl = { '/a': [chapter('/a', 1)], '/b': [chapter('/b', 1)] };
  await act(() => checkLibraryUpdates(engine, { force: true }));
  expect(feed).toHaveLength(0);

  useDeferred = true;
  deferred = {};
  const now = jest.spyOn(Date, 'now').mockImplementation(() => mockNow);
  try {
    let scan!: Promise<void>;
    await act(async () => {
      scan = checkLibraryUpdates(engine, { force: true });
      await settle();
      mockNow = 1000;
      deferred['/a']?.([chapter('/a', 1), chapter('/a', 2)]);
      await settle();
      mockNow = 2000;
      deferred['/b']?.([chapter('/b', 1), chapter('/b', 2)]);
      await settle();
      await scan;
    });
  } finally {
    now.mockRestore();
    useDeferred = false;
  }

  expect(feed.map(u => u.latestChapterUrl)).toEqual(['/b/2', '/a/2']);

  act(() => renderer?.unmount());
});
