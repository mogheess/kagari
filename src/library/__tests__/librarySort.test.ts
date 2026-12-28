jest.mock('@react-native-async-storage/async-storage', () => {
  const data: Record<string, string> = {
    '@kagari/librarySort/v1': JSON.stringify({
      mode: 'author',
      direction: 'asc',
      customOrder: ['1\u0000/b'],
    }),
  };
  return {
    data,
    getItem: jest.fn(async (key: string) => data[key] ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      data[key] = value;
    }),
  };
});

import {
  customOrderFromVisible,
  getLibrarySortSnapshot,
  reorderKeys,
  reorderSubsetOrder,
  setCustomLibraryOrder,
  setLibrarySortDirection,
  setLibrarySortMode,
  sortLibraryFavorites,
  type LibrarySortState,
} from '../librarySort';
import type { FavoriteManga } from '../favorites';

const { data } = jest.requireMock('@react-native-async-storage/async-storage');
const saved = () => JSON.parse(data['@kagari/librarySort/v1']);

function fav(
  url: string,
  title: string,
  opts: { artist?: string; author?: string; addedAt?: number } = {},
): FavoriteManga {
  return {
    sourceId: '1',
    url,
    title,
    artist: opts.artist,
    author: opts.author,
    addedAt: opts.addedAt ?? 0,
    categoryIds: [],
  };
}

const base: LibrarySortState = { mode: 'dateAdded', direction: 'desc', customOrder: [] };

describe('sortLibraryFavorites', () => {
  const titles = [
    fav('/c', 'charlie', { addedAt: 30 }),
    fav('/a', 'Alpha', { addedAt: 10 }),
    fav('/b', 'beta', { addedAt: 20 }),
  ];

  test('sorts by name in both directions', () => {
    expect(sortLibraryFavorites(titles, { ...base, mode: 'name', direction: 'asc' }).map(f => f.title))
      .toEqual(['Alpha', 'beta', 'charlie']);
    expect(sortLibraryFavorites(titles, { ...base, mode: 'name', direction: 'desc' }).map(f => f.title))
      .toEqual(['charlie', 'beta', 'Alpha']);
  });

  test('sorts by author, falling back to artist and leaving missing authors last', () => {
    const list = [
      fav('/1', 'One', { author: 'Zed' }),
      fav('/2', 'Two', { artist: 'amy' }),
      fav('/3', 'Three'),
      fav('/4', 'Four', { author: 'Bob' }),
    ];
    expect(
      sortLibraryFavorites(list, { ...base, mode: 'author', direction: 'asc' }).map(f => f.url),
    ).toEqual(['/2', '/4', '/1', '/3']);
    expect(
      sortLibraryFavorites(list, { ...base, mode: 'author', direction: 'desc' }).map(f => f.url),
    ).toEqual(['/1', '/4', '/2', '/3']);
  });

  test('prefers author over artist when both are present', () => {
    const list = [
      fav('/1', 'One', { author: 'Zed', artist: 'Amy' }),
      fav('/2', 'Two', { author: 'Amy', artist: 'Zed' }),
    ];
    expect(
      sortLibraryFavorites(list, { ...base, mode: 'author', direction: 'asc' }).map(f => f.url),
    ).toEqual(['/2', '/1']);
  });

  test('sorts by date added in both directions', () => {
    expect(sortLibraryFavorites(titles, { ...base, direction: 'desc' }).map(f => f.url)).toEqual([
      '/c',
      '/b',
      '/a',
    ]);
    expect(sortLibraryFavorites(titles, { ...base, direction: 'asc' }).map(f => f.url)).toEqual([
      '/a',
      '/b',
      '/c',
    ]);
  });

  test('uses the saved custom order and appends newly added titles', () => {
    const list = [
      fav('/c', 'C', { addedAt: 30 }),
      fav('/a', 'A', { addedAt: 10 }),
      fav('/b', 'B', { addedAt: 20 }),
      fav('/d', 'D', { addedAt: 40 }),
    ];
    const custom: LibrarySortState = {
      ...base,
      mode: 'custom',
      direction: 'asc',
      customOrder: ['1\u0000/c', '1\u0000/a', '1\u0000/unknown', '1\u0000/b'],
    };
    expect(sortLibraryFavorites(list, custom).map(f => f.url)).toEqual(['/c', '/a', '/b', '/d']);
    expect(sortLibraryFavorites(list, { ...custom, direction: 'desc' }).map(f => f.url)).toEqual([
      '/d',
      '/b',
      '/a',
      '/c',
    ]);
  });
});

test('reorderKeys moves a key and ignores invalid positions', () => {
  expect(reorderKeys(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
  expect(reorderKeys(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
  expect(reorderKeys(['a', 'b', 'c'], 0, 0)).toEqual(['a', 'b', 'c']);
  expect(reorderKeys(['a'], 0, 5)).toEqual(['a']);
});

test('customOrderFromVisible keeps the canonical ascending order', () => {
  expect(customOrderFromVisible(['a', 'b'], 'asc')).toEqual(['a', 'b']);
  expect(customOrderFromVisible(['a', 'b'], 'desc')).toEqual(['b', 'a']);
});

test('reorderSubsetOrder reorders only the visible titles in the full order', () => {
  expect(reorderSubsetOrder(['a', 'x', 'b', 'y', 'c'], ['a', 'b', 'c'], ['b', 'c', 'a']))
    .toEqual(['b', 'x', 'c', 'y', 'a']);
  expect(reorderSubsetOrder(['a', 'b'], ['a'], ['a', 'b'])).toEqual(['a', 'b']);
});

test('hydrates and persists sort mode, direction and custom order', async () => {
  await Promise.resolve();
  expect(getLibrarySortSnapshot()).toEqual({
    mode: 'author',
    direction: 'asc',
    customOrder: ['1\u0000/b'],
  });

  setLibrarySortMode('custom');
  setLibrarySortDirection('desc');
  setCustomLibraryOrder(['1\u0000/a', '1\u0000/b']);

  const state = getLibrarySortSnapshot();
  expect(state).toEqual({
    mode: 'custom',
    direction: 'desc',
    customOrder: ['1\u0000/b', '1\u0000/a'],
  });
  await new Promise<void>(resolve => setTimeout(() => resolve(), 0));
  expect(saved()).toEqual(state);
});
