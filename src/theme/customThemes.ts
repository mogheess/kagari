/**
 * User-created themes. Each one carries a full palette for dark and light, so
 * it works in either mode without a second decision. Like the built-in looks,
 * the editor only exposes the colours that define the surface, text and accent;
 * muted text, borders and glass are derived from them so those layers stay
 * coherent and readable.
 */
import { useSyncExternalStore } from 'react';
import { makePersistence } from '../store/persist';
import { mixHex, normalizeHexColor, withAlpha } from '../utils/color';
import type { ColorScheme, Palette } from './tokens';
import { themeById, type ThemePreset } from './themes';

export type CustomThemeId = `custom:${string}`;

/** The colours a person chooses directly; the rest of a Palette derives from these. */
export interface ThemeCore {
  bg: string;
  surface: string;
  elevated: string;
  text: string;
  accent: string;
  onAccent: string;
}

export interface CustomTheme {
  id: CustomThemeId;
  name: string;
  palettes: Record<ColorScheme, Palette>;
}

const STORAGE_KEY = '@kagari/custom-themes/v1';
const store = makePersistence<CustomTheme[]>(STORAGE_KEY);

type PendingTheme =
  | { kind: 'set'; theme: CustomTheme }
  | { kind: 'patch'; patch: Partial<Pick<CustomTheme, 'name' | 'palettes'>> }
  | { kind: 'delete' };

let themes: CustomTheme[] = [];
let hydrated = false;
let sequence = 0;
const pending = new Map<string, PendingTheme>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function derivePalette(core: ThemeCore, scheme: ColorScheme): Palette {
  const bg = normalizeHexColor(core.bg) ?? '#000000';
  const surface = normalizeHexColor(core.surface) ?? bg;
  const elevated = normalizeHexColor(core.elevated) ?? surface;
  const text = normalizeHexColor(core.text) ?? '#FFFFFF';
  const accent = normalizeHexColor(core.accent) ?? text;
  const onAccent = normalizeHexColor(core.onAccent) ?? '#000000';
  const dark = scheme === 'dark';

  return {
    bg,
    surface,
    elevated,
    border: dark ? 'rgba(255,255,255,0.10)' : 'rgba(16,18,24,0.08)',
    text,
    textMuted: mixHex(text, bg, 0.4),
    textFaint: mixHex(text, bg, 0.65),
    accent,
    onAccent,
    danger: dark ? '#FF6B6B' : '#D92D20',
    glass: withAlpha(mixHex(surface, bg, 0.25), dark ? 0.62 : 0.66),
    glassHighlight: dark ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.70)',
    scrim: dark ? 'rgba(0,0,0,0.35)' : 'rgba(255,255,255,0.30)',
    skeleton: dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)',
  };
}

export function paletteCore(palette: Palette): ThemeCore {
  return {
    bg: palette.bg,
    surface: palette.surface,
    elevated: palette.elevated,
    text: palette.text,
    accent: palette.accent,
    onAccent: palette.onAccent,
  };
}

export function newCustomThemeId(): CustomThemeId {
  sequence += 1;
  return `custom:${Date.now().toString(36)}${sequence.toString(36)}${Math.random()
    .toString(36)
    .slice(2, 6)}`;
}

function isPalette(value: unknown): value is Palette {
  if (!value || typeof value !== 'object') return false;
  const fields: (keyof Palette)[] = [
    'bg',
    'surface',
    'elevated',
    'border',
    'text',
    'textMuted',
    'textFaint',
    'accent',
    'onAccent',
    'danger',
    'glass',
    'glassHighlight',
    'scrim',
    'skeleton',
  ];
  const record = value as Record<string, unknown>;
  return fields.every(f => typeof record[f] === 'string');
}

function isCustomTheme(value: unknown): value is CustomTheme {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  const palettes = record.palettes as Record<string, unknown> | undefined;
  return (
    typeof record.id === 'string' &&
    record.id.startsWith('custom:') &&
    typeof record.name === 'string' &&
    !!palettes &&
    typeof palettes === 'object' &&
    isPalette(palettes.dark) &&
    isPalette(palettes.light)
  );
}

export function createCustomTheme(
  name: string,
  palettes: Record<ColorScheme, Palette>,
  id: CustomThemeId = newCustomThemeId(),
): CustomTheme {
  const theme: CustomTheme = { id, name: name.trim() || 'My theme', palettes };
  if (!hydrated) pending.set(theme.id, { kind: 'set', theme });
  themes = [...themes, theme];
  emit();
  store.save(themes);
  return theme;
}

export function updateCustomTheme(
  id: CustomThemeId,
  patch: Partial<Pick<CustomTheme, 'name' | 'palettes'>>,
): void {
  const existing = themes.find(t => t.id === id);
  if (!existing) {
    if (!hydrated) {
      const previous = pending.get(id);
      if (previous?.kind === 'patch') {
        pending.set(id, { kind: 'patch', patch: { ...previous.patch, ...patch } });
      } else if (!previous) {
        pending.set(id, { kind: 'patch', patch });
      }
    }
    return;
  }
  const updated: CustomTheme = {
    ...existing,
    ...patch,
    name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
  };
  if (!hydrated) pending.set(id, { kind: 'set', theme: updated });
  themes = themes.map(t => (t.id === id ? updated : t));
  emit();
  store.save(themes);
}

export function deleteCustomTheme(id: CustomThemeId): void {
  if (!hydrated) pending.set(id, { kind: 'delete' });
  if (!themes.some(t => t.id === id)) return;
  themes = themes.filter(t => t.id !== id);
  emit();
  store.save(themes);
}

export function customThemeToPreset(theme: CustomTheme): ThemePreset {
  return {
    id: theme.id,
    name: theme.name,
    hint: 'Your own palette',
    palettes: theme.palettes,
  };
}

/** Built-in first, then custom; unknown ids fall back to the default look. */
export function resolveThemePreset(
  id: string | undefined,
  customThemes: readonly CustomTheme[],
): ThemePreset {
  const custom = customThemes.find(t => t.id === id);
  if (custom) return customThemeToPreset(custom);
  return themeById(id ?? '');
}

export function getCustomTheme(id: string): CustomTheme | undefined {
  return themes.find(t => t.id === id);
}

export function useCustomThemes(): CustomTheme[] {
  return useSyncExternalStore(subscribe, () => themes);
}

async function hydrate(): Promise<void> {
  const stored = await store.load();
  const hadPending = pending.size > 0;
  if (Array.isArray(stored)) {
    const map = new Map<string, CustomTheme>();
    for (const item of stored) {
      if (isCustomTheme(item)) map.set(item.id, item);
    }
    for (const [id, op] of pending) {
      if (op.kind === 'delete') {
        map.delete(id);
      } else if (op.kind === 'set') {
        map.set(id, op.theme);
      } else {
        const base = map.get(id);
        if (!base) continue;
        map.set(id, {
          ...base,
          ...op.patch,
          name:
            op.patch.name !== undefined
              ? op.patch.name.trim() || base.name
              : base.name,
        });
      }
    }
    themes = [...map.values()];
  }
  hydrated = true;
  pending.clear();
  emit();
  // Early edits raced the load; keep the merged result on disk.
  if (hadPending) store.save(themes);
}

hydrate().catch(() => {});
