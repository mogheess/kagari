import type { ExtensionCrashDto } from '../../engine/types';

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
}));

const mockState: { crashes: ExtensionCrashDto[]; notify: () => void } = {
  crashes: [],
  notify: () => {},
};
const mockListSources = jest.fn(async () => [
  { id: '1', extensionPkg: 'ext.a' },
  { id: '2', extensionPkg: 'ext.a' },
  { id: '3', extensionPkg: 'ext.b' },
]);
jest.mock('../../engine', () => ({
  getEngine: () => ({
    listSources: mockListSources,
    takeExtensionCrashes: async () => mockState.crashes.splice(0),
    onExtensionCrash: (listener: () => void) => {
      mockState.notify = listener;
      return () => {};
    },
  }),
}));
const mockRecord = jest.fn();
jest.mock('../sourceHealth', () => ({ recordSourceResult: mockRecord }));

const settle = () => new Promise<void>(resolve => setImmediate(() => resolve()));

/** Loads the module as a launch does, with `crashes` waiting from before. */
function launch(crashes: ExtensionCrashDto[]) {
  jest.resetModules();
  mockRecord.mockClear();
  mockState.crashes = crashes;
  return require('../extensionCrashes') as typeof import('../extensionCrashes');
}

test('a launch after a crash that closed the app names its sources', async () => {
  const { sourcesThatClosedTheApp } = launch([{ pkg: 'ext.a', message: 'x', fatal: true }]);
  expect([...(await sourcesThatClosedTheApp())]).toEqual(['1', '2']);
  expect(mockRecord.mock.calls).toEqual([['1', false], ['2', false]]);
});

test('a contained crash marks the source without keeping it from reopening', async () => {
  const { sourcesThatClosedTheApp } = launch([{ pkg: 'ext.b', message: 'x', fatal: false }]);
  expect((await sourcesThatClosedTheApp()).size).toBe(0);
  expect(mockRecord.mock.calls).toEqual([['3', false]]);
});

test('a crash while the app runs marks the source right away', async () => {
  const { sourcesThatClosedTheApp } = launch([]);
  expect((await sourcesThatClosedTheApp()).size).toBe(0);
  expect(mockRecord).not.toHaveBeenCalled();

  mockState.crashes = [{ pkg: 'ext.b', message: 'x', fatal: false }];
  mockState.notify();
  await settle();
  expect(mockRecord.mock.calls).toEqual([['3', false]]);
});
