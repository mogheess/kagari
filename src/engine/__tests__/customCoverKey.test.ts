import { NativeModules } from 'react-native';
import { mangaCoverKey } from '../../library/mangaCovers';

jest.mock('../../store/persist', () => ({
  makePersistence: () => ({ load: async () => null, save: () => {} }),
}));

const saveCustomCover = jest.fn(async (_uri: string, key: string) => `file:///${key}`);
NativeModules.ManhwaEngine = { saveCustomCover };

const { getEngine } = require('..') as typeof import('..');

/** What native receives: strings are cut at the first NUL on the way there. */
const receivedKey = (call: number) => saveCustomCover.mock.calls[call][1].split('\0')[0];

it('gives each title of a source its own cover file', async () => {
  const engine = getEngine();
  await engine.saveCustomCover('content://a', mangaCoverKey('1', '/title/a'));
  await engine.saveCustomCover('content://b', mangaCoverKey('1', '/title/b'));

  expect(receivedKey(0)).toContain('/title/a');
  expect(receivedKey(1)).toContain('/title/b');
});
