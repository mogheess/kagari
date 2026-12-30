jest.mock('@react-native-async-storage/async-storage', () => {
  const palette = {
    bg: '#010203',
    surface: '#111213',
    elevated: '#212223',
    border: '#313233',
    text: '#f1f2f3',
    textMuted: '#a1a2a3',
    textFaint: '#717273',
    accent: '#abcdef',
    onAccent: '#000000',
    danger: '#ff6b6b',
    glass: '#1b1c1d',
    glassHighlight: '#ffffff',
    scrim: '#000000',
    skeleton: '#ffffff',
  };
  const data: Record<string, string> = {
    '@kagari/appearance/v1': JSON.stringify({
      themeId: 'custom:mine',
      amoled: false,
      density: 'comfortable',
      corners: 'soft',
      backdrop: 'ink',
    }),
    '@kagari/custom-themes/v1': JSON.stringify([
      { id: 'custom:mine', name: 'Mine', palettes: { dark: palette, light: palette } },
    ]),
    '@kagari/custom-backdrops/v1': JSON.stringify([
      { id: 'custom:mine', name: 'My backdrop', uri: 'file:///backdrop.webp' },
    ]),
  };
  return {
    getItem: jest.fn(async (key: string) => data[key] ?? null),
    setItem: jest.fn(async () => undefined),
  };
});

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import {
  ThemeProvider,
  useAppearance,
  useBackdrop,
  useScreenCanvas,
  useTheme,
} from '../ThemeProvider';

test('a custom theme keeps its colours and can show a custom backdrop', async () => {
  let accent = '';
  let bg = '';
  let backdropId = '';
  let backdropUri: unknown;
  let canvas = '';
  let setAppearance: ReturnType<typeof useAppearance>['setAppearance'] = () => {};
  function Probe() {
    accent = useTheme().colors.accent;
    bg = useTheme().colors.bg;
    const backdrop = useBackdrop();
    backdropId = backdrop?.id ?? '';
    backdropUri = (backdrop?.image as { uri?: string } | undefined)?.uri;
    canvas = useScreenCanvas();
    setAppearance = useAppearance().setAppearance;
    return null;
  }

  let renderer: TestRenderer.ReactTestRenderer | undefined;
  await act(async () => {
    renderer = TestRenderer.create(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
  });

  // The stored backdrop is the built-in Ink default: it tints built-in looks
  // but must not replace a custom theme's own colours.
  expect(accent).toBe('#abcdef');
  expect(bg).toBe('#010203');
  expect(backdropId).toBe('ink');

  await act(async () => {
    setAppearance({ backdrop: 'custom:mine' });
  });
  expect(accent).toBe('#abcdef');
  expect(bg).toBe('#010203');
  expect(backdropId).toBe('custom:mine');
  expect(backdropUri).toBe('file:///backdrop.webp');
  expect(canvas).toBe('transparent');
  act(() => renderer?.unmount());
});
