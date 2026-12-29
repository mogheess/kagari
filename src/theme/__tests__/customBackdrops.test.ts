jest.mock('@react-native-async-storage/async-storage', () => {
  const data: Record<string, string> = {
    '@kagari/custom-backdrops/v1': JSON.stringify([
      { id: 'custom:stored', name: 'Stored', uri: 'file:///stored.jpg' },
      { id: 'custom:gone', name: 'Gone', uri: 'file:///gone.jpg' },
    ]),
  };
  return {
    data,
    getItem: jest.fn(async (key: string) => data[key] ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      data[key] = value;
    }),
  };
});

import { backdropById } from '../backdrops';
import {
  addCustomBackdrop,
  customBackdropStorageKey,
  deleteCustomBackdrop,
  getCustomBackdrop,
  newCustomBackdropId,
  updateCustomBackdrop,
} from '../customBackdrops';

const { data } = jest.requireMock('@react-native-async-storage/async-storage');
const saved = () =>
  JSON.parse(data['@kagari/custom-backdrops/v1']) as { id: string; name: string; uri: string }[];

async function settle(): Promise<void> {
  await new Promise<void>(resolve => {
    setTimeout(() => resolve(), 0);
  });
}

test('custom backdrops hydrate, merge early edits, and resolve as backdrops', async () => {
  updateCustomBackdrop('custom:stored', { name: 'Renamed' });
  deleteCustomBackdrop('custom:gone');
  const earlyId = newCustomBackdropId();
  const early = addCustomBackdrop('Early', 'file:///early.png', earlyId);
  await settle();

  expect(getCustomBackdrop('custom:stored')?.name).toBe('Renamed');
  expect(getCustomBackdrop('custom:gone')).toBeUndefined();
  expect(getCustomBackdrop(early.id)?.uri).toBe('file:///early.png');
  expect(saved().map(b => b.id).sort()).toEqual(['custom:stored', early.id].sort());

  const stored = getCustomBackdrop('custom:stored')!;
  expect(customBackdropStorageKey(stored.id)).toBe('custom-backdrop:custom:stored');
  const resolved = backdropById(stored.id, [stored]);
  expect(resolved?.name).toBe('Renamed');
  expect(resolved?.image).toEqual({ uri: 'file:///stored.jpg' });
  expect(resolved?.colors).toBeUndefined();
  expect(backdropById('custom:missing', [stored])).toBeUndefined();

  updateCustomBackdrop(early.id, { uri: 'file:///replaced.webp' });
  expect(getCustomBackdrop(early.id)?.uri).toBe('file:///replaced.webp');
  deleteCustomBackdrop(early.id);
  await settle();
  expect(getCustomBackdrop(early.id)).toBeUndefined();
  expect(saved().map(b => b.id)).toEqual(['custom:stored']);
});
