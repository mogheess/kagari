let mockRelease: (value: string | null) => void = () => {};

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(() => new Promise<string | null>(resolve => { mockRelease = resolve; })),
  setItem: jest.fn(async () => undefined),
}));

import { isPinned, setPinnedSources } from '../pinned';

describe('bulk pinning', () => {
  test('a bulk selection before hydration wins over the stored set', async () => {
    setPinnedSources(['a', 'b']);
    mockRelease(JSON.stringify(['z']));
    await Promise.resolve();
    await Promise.resolve();

    expect(isPinned('a')).toBe(true);
    expect(isPinned('b')).toBe(true);
    expect(isPinned('z')).toBe(false);
  });

  test('a later bulk selection replaces the pinned set and dedupes', () => {
    setPinnedSources(['c', 'c', 'd']);
    expect(isPinned('a')).toBe(false);
    expect(isPinned('c')).toBe(true);
    expect(isPinned('d')).toBe(true);
  });
});
