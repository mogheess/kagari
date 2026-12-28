// The store loads as it's imported, so what it finds has to be set up in here.
jest.mock('@react-native-async-storage/async-storage', () => {
  const data: Record<string, string> = {
    '@kagari/mangaCovers/v1': JSON.stringify({
      '1\u0000/stored': 'file:///stored.jpg',
      '1\u0000/reset': 'file:///reset.jpg',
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

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import {
  clearMangaCover,
  getMangaCover,
  setMangaCover,
  useCustomCover,
  useMangaCover,
} from '../mangaCovers';

const { data } = jest.requireMock('@react-native-async-storage/async-storage');
const saved = () => JSON.parse(data['@kagari/mangaCovers/v1']);

test('keeps a custom cover per title, over stored data and earlier resets', async () => {
  const seen: Record<string, string | undefined> = {};
  const fallbacks: Record<string, string | undefined> = {};
  function Probe({ url }: { url: string }) {
    seen[url] = useCustomCover('1', url);
    fallbacks[url] = useMangaCover('1', url, 'https://source/cover.jpg');
    return null;
  }

  // Changed before the stored covers have loaded: the newer choices win and a
  // reset in that window isn't resurrected by the stored copy.
  clearMangaCover('1', '/reset');
  setMangaCover('1', '/early', 'file:///early.jpg');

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
  expect(seen).toEqual({
    '/stored': 'file:///stored.jpg',
    '/reset': undefined,
    '/early': 'file:///early.jpg',
    '/other': undefined,
  });
  expect(fallbacks['/stored']).toBe('file:///stored.jpg');
  expect(fallbacks['/reset']).toBe('https://source/cover.jpg');
  expect(getMangaCover('1', '/early')).toBe('file:///early.jpg');
  expect(saved()).toEqual({
    '1\u0000/stored': 'file:///stored.jpg',
    '1\u0000/early': 'file:///early.jpg',
  });

  await act(async () => setMangaCover('1', '/other', 'file:///other.jpg'));
  expect(seen['/other']).toBe('file:///other.jpg');

  await act(async () => clearMangaCover('1', '/stored'));
  expect(seen['/stored']).toBeUndefined();
  expect(saved()).toEqual({
    '1\u0000/early': 'file:///early.jpg',
    '1\u0000/other': 'file:///other.jpg',
  });

  act(() => renderer?.unmount());
});
