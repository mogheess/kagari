/**
 * Library sort preference (persisted) and pure ordering helpers.
 *
 * The custom mode keeps a user-defined order keyed by favorite identity
 * (`sourceId\u0000url`). Like every other mode it has an ascending canonical
 * order, and descending simply reverses the visible list.
 */
import { useSyncExternalStore } from 'react';
import { makePersistence } from '../store/persist';
import { favoriteKey, type FavoriteManga } from './favorites';

export type LibrarySortMode = 'name' | 'author' | 'dateAdded' | 'custom';
export type LibrarySortDirection = 'asc' | 'desc';

export interface LibrarySortState {
  mode: LibrarySortMode;
  direction: LibrarySortDirection;
  /** Ascending custom order as favorite keys. */
  customOrder: string[];
}

export const DEFAULT_LIBRARY_SORT: LibrarySortState = {
  mode: 'dateAdded',
  direction: 'desc',
  customOrder: [],
};

function compareText(a: string, b: string): number {
  return a.trim().toLowerCase().localeCompare(b.trim().toLowerCase());
}

function compareKeys(a: FavoriteManga, b: FavoriteManga): number {
  return favoriteKey(a.sourceId, a.url).localeCompare(favoriteKey(b.sourceId, b.url));
}

export function libraryAuthorOf(f: {
  author?: string;
  artist?: string;
}): string {
  return (f.author ?? f.artist ?? '').trim();
}

/** Pure: returns a sorted copy of the favorites for the given preference. */
export function sortLibraryFavorites(
  favorites: readonly FavoriteManga[],
  sort: LibrarySortState,
): FavoriteManga[] {
  const direction = sort.direction === 'asc' ? 1 : -1;

  if (sort.mode === 'custom') {
    const order = new Map<string, number>();
    sort.customOrder.forEach((key, index) => {
      if (!order.has(key)) order.set(key, index);
    });
    const known: FavoriteManga[] = [];
    const fresh: FavoriteManga[] = [];
    for (const f of favorites) {
      if (order.has(favoriteKey(f.sourceId, f.url))) known.push(f);
      else fresh.push(f);
    }
    known.sort(
      (a, b) =>
        (order.get(favoriteKey(a.sourceId, a.url)) ?? 0) -
          (order.get(favoriteKey(b.sourceId, b.url)) ?? 0) ||
        compareKeys(a, b),
    );
    // New titles join the end of the canonical (ascending) order, so they
    // appear at the top in descending mode, where newest added lives.
    fresh.sort((a, b) => a.addedAt - b.addedAt || compareKeys(a, b));
    const canonical = [...known, ...fresh];
    return sort.direction === 'desc' ? canonical.reverse() : canonical;
  }

  return [...favorites].sort((a, b) => {
    if (sort.mode === 'author') {
      const av = libraryAuthorOf(a);
      const bv = libraryAuthorOf(b);
      // Missing authors stay at the end in either direction.
      if (!av && !bv) return compareKeys(a, b) * direction;
      if (!av) return 1;
      if (!bv) return -1;
      return compareText(av, bv) * direction || compareKeys(a, b) * direction;
    }
    if (sort.mode === 'name') {
      return compareText(a.title, b.title) * direction || compareKeys(a, b) * direction;
    }
    return (a.addedAt - b.addedAt) * direction || compareKeys(a, b) * direction;
  });
}

/** Moves the key at `from` to `to`, returning a new array. */
export function reorderKeys(keys: readonly string[], from: number, to: number): string[] {
  const next = [...keys];
  if (from < 0 || from >= next.length || to < 0 || to >= next.length || from === to) return next;
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

/** Converts a displayed custom order into the canonical ascending order. */
export function customOrderFromVisible(
  displayKeys: readonly string[],
  direction: LibrarySortDirection,
): string[] {
  return direction === 'desc' ? [...displayKeys].reverse() : [...displayKeys];
}

/**
 * Applies a reorder made inside a filtered subset to the full displayed custom
 * order. Only the visible titles change places; titles hidden by the filter
 * keep their positions.
 */
export function reorderSubsetOrder(
  fullDisplayKeys: readonly string[],
  visibleBefore: readonly string[],
  visibleAfter: readonly string[],
): string[] {
  if (visibleBefore.length !== visibleAfter.length) return [...fullDisplayKeys];
  const visible = new Set(visibleBefore);
  const positions: number[] = [];
  fullDisplayKeys.forEach((key, index) => {
    if (visible.has(key)) positions.push(index);
  });
  if (positions.length !== visibleAfter.length) return [...fullDisplayKeys];
  const next = [...fullDisplayKeys];
  positions.forEach((position, index) => {
    next[position] = visibleAfter[index];
  });
  return next;
}

const store = makePersistence<LibrarySortState>('@kagari/librarySort/v1');

let sortState: LibrarySortState = { ...DEFAULT_LIBRARY_SORT, customOrder: [] };
const listeners = new Set<() => void>();
const touched = new Set<'mode' | 'direction' | 'customOrder'>();

function emit(): void {
  for (const l of listeners) l();
}

function persist(): void {
  store.save(sortState);
}

function isMode(value: unknown): value is LibrarySortMode {
  return value === 'name' || value === 'author' || value === 'dateAdded' || value === 'custom';
}

function isDirection(value: unknown): value is LibrarySortDirection {
  return value === 'asc' || value === 'desc';
}

async function hydrate(): Promise<void> {
  const stored = await store.load();
  if (stored && typeof stored === 'object') {
    const next: LibrarySortState = { ...sortState, customOrder: [...sortState.customOrder] };
    if (!touched.has('mode') && isMode(stored.mode)) next.mode = stored.mode;
    if (!touched.has('direction') && isDirection(stored.direction)) {
      next.direction = stored.direction;
    }
    if (!touched.has('customOrder') && Array.isArray(stored.customOrder)) {
      next.customOrder = stored.customOrder.filter((key): key is string => typeof key === 'string');
    }
    sortState = next;
    emit();
    persist();
  }
}

export function setLibrarySortMode(mode: LibrarySortMode): void {
  if (sortState.mode === mode) return;
  touched.add('mode');
  sortState = { ...sortState, mode };
  emit();
  persist();
}

export function setLibrarySortDirection(direction: LibrarySortDirection): void {
  if (sortState.direction === direction) return;
  touched.add('direction');
  sortState = { ...sortState, direction };
  emit();
  persist();
}

/** Saves the visible custom order, accounting for the current direction. */
export function setCustomLibraryOrder(displayKeys: readonly string[]): void {
  touched.add('customOrder');
  sortState = {
    ...sortState,
    customOrder: customOrderFromVisible(displayKeys, sortState.direction),
  };
  emit();
  persist();
}

export function resetCustomLibraryOrder(): void {
  if (sortState.customOrder.length === 0) return;
  touched.add('customOrder');
  sortState = { ...sortState, customOrder: [] };
  emit();
  persist();
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot(): LibrarySortState {
  return sortState;
}

export function getLibrarySortSnapshot(): LibrarySortState {
  return sortState;
}

export function useLibrarySort(): LibrarySortState {
  return useSyncExternalStore(subscribe, getSnapshot);
}

hydrate().catch(() => undefined);
