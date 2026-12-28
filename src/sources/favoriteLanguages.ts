/**
 * Ordered favorite languages and how much of the language filter they show.
 *
 * The filter rows used to order languages by the phone's locale, then English,
 * then whichever languages were switched on. Favorites give the user explicit
 * control: they pick and reorder the languages they read, and the filter shows
 * them first, between separators, ahead of the rest. The mode decides whether
 * the rest is shown at all.
 *
 * Persisted with AsyncStorage and exposed reactively via useSyncExternalStore.
 */
import { useSyncExternalStore } from 'react';
import { makePersistence } from '../store/persist';
import { getEngine } from '../engine';
import { languageKeys } from '../utils/lang';

export type LanguageFilterMode = 'all' | 'all-favorites' | 'favorites';

export interface LanguageFilterModeOption {
  value: LanguageFilterMode;
  label: string;
  description: string;
}

export const LANGUAGE_FILTER_MODES: readonly LanguageFilterModeOption[] = [
  {
    value: 'all',
    label: 'All languages',
    description: 'Show every language, with your favorites first.',
  },
  {
    value: 'all-favorites',
    label: 'All & Favorites only',
    description: 'Show All and your favorite languages, without the rest.',
  },
  {
    value: 'favorites',
    label: 'Favorites only',
    description: 'Show only your favorite languages.',
  },
];

const favoritesStore = makePersistence<string[]>('@kagari/favorite-languages/v1');
const legacyEnabledStore = makePersistence<string[]>('@kagari/enabled-languages/v1');
const modeStore = makePersistence<LanguageFilterMode>('@kagari/language-filter-mode/v1');

function isMode(value: unknown): value is LanguageFilterMode {
  return value === 'all' || value === 'all-favorites' || value === 'favorites';
}

function intlTags(): string[] {
  try {
    return [Intl.DateTimeFormat().resolvedOptions().locale];
  } catch {
    return [];
  }
}

function defaultFavoriteLanguages(phoneTags: readonly string[]): string[] {
  return [...new Set([...phoneTags.flatMap(languageKeys), 'en'])];
}

function normalize(codes: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of codes) {
    if (typeof raw !== 'string') continue;
    const code = raw.trim();
    const key = code.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(code);
  }
  return out;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const has = (codes: readonly string[], code: string) => codes.some(c => same(c, code));

let favorites: string[] = defaultFavoriteLanguages(intlTags());
let mode: LanguageFilterMode = 'all';
let hydrated = false;
// Mutations made before the stored lists load are replayed on top of them so
// early taps are neither lost nor able to overwrite the saved order.
const pendingOps: Array<(base: string[]) => string[]> = [];
let modeChangedBeforeHydrate = false;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

function persist(): void {
  favoritesStore.save(favorites);
}

function applyOp(op: (base: string[]) => string[]): void {
  favorites = op(favorites);
  if (hydrated) persist();
  else pendingOps.push(op);
  emit();
}

async function hydrate(): Promise<void> {
  const [storedFavorites, storedLegacy, storedMode] = await Promise.all([
    favoritesStore.load(),
    legacyEnabledStore.load(),
    modeStore.load(),
  ]);

  let base: string[] | null = null;
  if (storedFavorites && Array.isArray(storedFavorites)) {
    base = normalize(storedFavorites);
  } else if (storedLegacy && Array.isArray(storedLegacy) && storedLegacy.length > 0) {
    // Carry over the old enabled-languages order as favorites.
    base = normalize(storedLegacy);
  }
  if (!base) {
    const phone = await getEngine()
      .getDeviceLanguages()
      .catch(() => []);
    base = defaultFavoriteLanguages(phone.length > 0 ? phone : intlTags());
  }

  favorites = pendingOps.reduce((list, op) => op(list), base);
  pendingOps.length = 0;

  if (!modeChangedBeforeHydrate && isMode(storedMode)) mode = storedMode;
  hydrated = true;
  emit();
  persist();
  modeStore.save(mode);
}

export function addFavoriteLanguage(code: string): void {
  const trimmed = code.trim();
  if (!trimmed) return;
  applyOp(list => (has(list, trimmed) ? list : [...list, trimmed]));
}

export function removeFavoriteLanguage(code: string): void {
  applyOp(list => list.filter(c => !same(c, code)));
}

export function toggleFavoriteLanguage(code: string): void {
  const trimmed = code.trim();
  if (!trimmed) return;
  applyOp(list =>
    has(list, trimmed) ? list.filter(c => !same(c, trimmed)) : [...list, trimmed],
  );
}

/** Moves a favorite one place earlier (-1) or later (+1). */
export function moveFavoriteLanguage(code: string, direction: -1 | 1): void {
  applyOp(list => {
    const index = list.findIndex(c => same(c, code));
    const target = index + direction;
    if (index < 0 || target < 0 || target >= list.length) return list;
    const next = list.slice();
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  });
}

export function setFavoriteLanguages(codes: string[]): void {
  const next = normalize(codes);
  applyOp(() => next);
}

export function setLanguageFilterMode(next: LanguageFilterMode): void {
  if (!isMode(next) || next === mode) return;
  mode = next;
  if (hydrated) modeStore.save(mode);
  else modeChangedBeforeHydrate = true;
  emit();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getFavoritesSnapshot(): string[] {
  return favorites;
}

function getModeSnapshot(): LanguageFilterMode {
  return mode;
}

export function useFavoriteLanguages(): string[] {
  return useSyncExternalStore(subscribe, getFavoritesSnapshot);
}

export function useLanguageFilterMode(): LanguageFilterMode {
  return useSyncExternalStore(subscribe, getModeSnapshot);
}

export interface PartitionedLanguages {
  /** Whether the "All" chip belongs in the row. */
  showAll: boolean;
  /** Favorite languages present in the list, in the user's order. */
  favorites: string[];
  /** Remaining languages, when the mode allows showing them. */
  rest: string[];
}

/**
 * Splits a language list into the filter row's groups. If none of the favorites
 * are present in this list (e.g. a source set with only other languages), it
 * falls back to showing the full list so the filter never disappears.
 */
export function partitionLanguages(
  languages: readonly string[],
  favoriteCodes: readonly string[],
  filterMode: LanguageFilterMode,
): PartitionedLanguages {
  const byKey = new Map(languages.map(l => [l.toLowerCase(), l]));
  const favoriteLangs: string[] = [];
  const seen = new Set<string>();
  for (const fav of favoriteCodes) {
    const key = fav.toLowerCase();
    const actual = byKey.get(key);
    if (actual && !seen.has(key)) {
      seen.add(key);
      favoriteLangs.push(actual);
    }
  }
  const rest = languages.filter(l => !seen.has(l.toLowerCase()));
  if (favoriteLangs.length === 0) {
    return { showAll: true, favorites: [], rest: [...languages] };
  }
  if (filterMode === 'all') {
    return { showAll: true, favorites: favoriteLangs, rest };
  }
  if (filterMode === 'all-favorites') {
    return { showAll: true, favorites: favoriteLangs, rest: [] };
  }
  return { showAll: false, favorites: favoriteLangs, rest: [] };
}

hydrate().catch(() => {});
