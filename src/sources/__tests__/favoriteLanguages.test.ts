jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
}));

import { partitionLanguages } from '../favoriteLanguages';

const langs = ['en', 'fr', 'ja', 'pt-BR', 'es'];

describe('partitionLanguages', () => {
  test('puts favorites first in the user order, then the rest', () => {
    expect(partitionLanguages(langs, ['ja', 'pt-br'], 'all')).toEqual({
      showAll: true,
      favorites: ['ja', 'pt-BR'],
      rest: ['en', 'fr', 'es'],
    });
  });

  test('all & favorites only keeps All and hides the rest', () => {
    expect(partitionLanguages(langs, ['fr', 'ja'], 'all-favorites')).toEqual({
      showAll: true,
      favorites: ['fr', 'ja'],
      rest: [],
    });
  });

  test('favorites only hides All and the rest', () => {
    expect(partitionLanguages(langs, ['en'], 'favorites')).toEqual({
      showAll: false,
      favorites: ['en'],
      rest: [],
    });
  });

  test('favorites that are not in this language list do not hide the filter', () => {
    expect(partitionLanguages(langs, ['ko'], 'favorites')).toEqual({
      showAll: true,
      favorites: [],
      rest: langs,
    });
  });

  test('duplicate favorites only appear once', () => {
    expect(partitionLanguages(langs, ['en', 'EN', 'ja'], 'favorites')).toEqual({
      showAll: false,
      favorites: ['en', 'ja'],
      rest: [],
    });
  });
});
