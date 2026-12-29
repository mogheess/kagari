jest.mock('@react-native-async-storage/async-storage', () => {
  const data: Record<string, string> = {
    '@kagari/custom-themes/v1': JSON.stringify([
      {
        id: 'custom:stored',
        name: 'Stored',
        palettes: {
          dark: {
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
          },
          light: {
            bg: '#fefefe',
            surface: '#ffffff',
            elevated: '#ffffff',
            border: '#dddddd',
            text: '#111111',
            textMuted: '#555555',
            textFaint: '#888888',
            accent: '#a96410',
            onAccent: '#ffffff',
            danger: '#d92d20',
            glass: '#fafafa',
            glassHighlight: '#ffffff',
            scrim: '#ffffff',
            skeleton: '#000000',
          },
        },
      },
      {
        id: 'custom:gone',
        name: 'Gone',
        palettes: {
          dark: {
            bg: '#000000',
            surface: '#000000',
            elevated: '#000000',
            border: '#000000',
            text: '#ffffff',
            textMuted: '#ffffff',
            textFaint: '#ffffff',
            accent: '#ffffff',
            onAccent: '#000000',
            danger: '#ff0000',
            glass: '#000000',
            glassHighlight: '#ffffff',
            scrim: '#000000',
            skeleton: '#ffffff',
          },
          light: {
            bg: '#ffffff',
            surface: '#ffffff',
            elevated: '#ffffff',
            border: '#000000',
            text: '#000000',
            textMuted: '#000000',
            textFaint: '#000000',
            accent: '#000000',
            onAccent: '#ffffff',
            danger: '#ff0000',
            glass: '#ffffff',
            glassHighlight: '#ffffff',
            scrim: '#ffffff',
            skeleton: '#000000',
          },
        },
      },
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

import {
  createCustomTheme,
  deleteCustomTheme,
  derivePalette,
  getCustomTheme,
  paletteCore,
  resolveThemePreset,
  updateCustomTheme,
} from '../customThemes';

const { data } = jest.requireMock('@react-native-async-storage/async-storage');
const saved = () => JSON.parse(data['@kagari/custom-themes/v1']) as { id: string; name: string }[];

async function settle(): Promise<void> {
  await new Promise<void>(resolve => {
    setTimeout(() => resolve(), 0);
  });
}

test('custom themes hydrate, merge early edits, and persist', async () => {
  const palettes = {
    dark: derivePalette(
      {
        bg: '#101010',
        surface: '#202020',
        elevated: '#303030',
        text: '#f0f0f0',
        accent: '#ff8800',
        onAccent: '#000000',
      },
      'dark',
    ),
    light: derivePalette(
      {
        bg: '#fafafa',
        surface: '#ffffff',
        elevated: '#ffffff',
        text: '#101010',
        accent: '#aa5500',
        onAccent: '#ffffff',
      },
      'light',
    ),
  };

  // Before hydration: rename a stored theme, delete another, add a new one.
  updateCustomTheme('custom:stored', { name: 'Renamed' });
  deleteCustomTheme('custom:gone');
  const early = createCustomTheme('Early', palettes);
  await settle();

  expect(getCustomTheme('custom:stored')?.name).toBe('Renamed');
  expect(getCustomTheme('custom:gone')).toBeUndefined();
  expect(getCustomTheme(early.id)?.name).toBe('Early');
  expect(saved().map(t => t.id).sort()).toEqual(['custom:stored', early.id].sort());

  const stored = getCustomTheme('custom:stored')!;
  const resolved = resolveThemePreset(stored.id, [stored]);
  expect(resolved.name).toBe('Renamed');
  expect(resolved.palettes.dark.bg).toBe('#010203');
  expect(resolveThemePreset('custom:missing', [stored]).id).toBe('ink');

  updateCustomTheme(early.id, { name: 'Edited' });
  expect(getCustomTheme(early.id)?.name).toBe('Edited');
  deleteCustomTheme(early.id);
  await settle();
  expect(getCustomTheme(early.id)).toBeUndefined();
  expect(saved().map(t => t.id)).toEqual(['custom:stored']);
});

test('derives readable supporting colours from a theme core', () => {
  const palette = derivePalette(
    {
      bg: '#101010',
      surface: '#1c1c1c',
      elevated: '#262626',
      text: '#f5f5f5',
      accent: '#e0a548',
      onAccent: '#241703',
    },
    'dark',
  );
  expect(paletteCore(palette)).toEqual({
    bg: '#101010',
    surface: '#1c1c1c',
    elevated: '#262626',
    text: '#f5f5f5',
    accent: '#e0a548',
    onAccent: '#241703',
  });
  expect(palette.glass.endsWith('9e')).toBe(true);
});
