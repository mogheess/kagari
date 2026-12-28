// The store loads as it's imported, so what it finds has to be set up in here.
jest.mock('@react-native-async-storage/async-storage', () => {
  const data: Record<string, string> = {
    '@kagari/chapterSort/v1': JSON.stringify({ '1\u0000/stored': true, '1\u0000/reset': true }),
  };
  return {
    data,
    getItem: jest.fn(async (key: string) => data[key] ?? null),
    setItem: jest.fn(async (key: string, value: string) => {
      data[key] = value;
    }),
  };
});

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { setOldestFirst, useOldestFirst } from '../chapterSort';

const { data } = jest.requireMock('@react-native-async-storage/async-storage');
const saved = () => JSON.parse(data['@kagari/chapterSort/v1']);

test('remembers the sort per title, over what was stored', async () => {
  const seen: Record<string, boolean> = {};
  function Probe({ url }: { url: string }) {
    seen[url] = useOldestFirst('1', url);
    return null;
  }

  // Changed before the stored choices have loaded: the newer choice wins.
  setOldestFirst('1', '/reset', false);
  setOldestFirst('1', '/early', true);

  let renderer: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = TestRenderer.create(
      <>
        <Probe url="/stored" />
        <Probe url="/reset" />
        <Probe url="/early" />
        <Probe url="/other" />
      </>,
    );
  });
  expect(seen).toEqual({ '/stored': true, '/reset': false, '/early': true, '/other': false });
  expect(saved()).toEqual({ '1\u0000/stored': true, '1\u0000/early': true });

  await act(async () => setOldestFirst('1', '/stored', false));
  expect(seen['/stored']).toBe(false);
  expect(saved()).toEqual({ '1\u0000/early': true });

  act(() => renderer?.unmount());
});
