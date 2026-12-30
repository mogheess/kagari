/**
 * User-supplied backdrops. The image is copied into app storage by the native
 * image store and only the local `file://` uri is kept here, so a gallery pick
 * that later disappears does not break the wallpaper.
 *
 * Hydration is merge-safe: backdrops added, renamed or removed before storage
 * loads win over the stored copy.
 */
import { useSyncExternalStore } from 'react';
import { makePersistence } from '../store/persist';

export type CustomBackdropId = `custom:${string}`;

export interface CustomBackdrop {
  id: CustomBackdropId;
  name: string;
  /** Persistent local file:// uri. */
  uri: string;
}

const STORAGE_KEY = '@kagari/custom-backdrops/v1';
const store = makePersistence<CustomBackdrop[]>(STORAGE_KEY);

type PendingBackdrop =
  | { kind: 'set'; backdrop: CustomBackdrop }
  | { kind: 'patch'; patch: Partial<Pick<CustomBackdrop, 'name' | 'uri'>> }
  | { kind: 'delete' };

let backdrops: CustomBackdrop[] = [];
let hydrated = false;
let sequence = 0;
const pending = new Map<string, PendingBackdrop>();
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

export function newCustomBackdropId(): CustomBackdropId {
  sequence += 1;
  return `custom:${Date.now().toString(36)}${sequence.toString(36)}${Math.random()
    .toString(36)
    .slice(2, 6)}`;
}

/** Stable key for the native persistent image store. */
export function customBackdropStorageKey(id: CustomBackdropId): string {
  return `custom-backdrop:${id}`;
}

export function addCustomBackdrop(
  name: string,
  uri: string,
  id: CustomBackdropId = newCustomBackdropId(),
): CustomBackdrop {
  const backdrop: CustomBackdrop = {
    id,
    name: name.trim() || 'My backdrop',
    uri,
  };
  if (!hydrated) pending.set(backdrop.id, { kind: 'set', backdrop });
  backdrops = [...backdrops, backdrop];
  emit();
  store.save(backdrops);
  return backdrop;
}

export function updateCustomBackdrop(
  id: CustomBackdropId,
  patch: Partial<Pick<CustomBackdrop, 'name' | 'uri'>>,
): void {
  const existing = backdrops.find(b => b.id === id);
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
  const updated: CustomBackdrop = {
    ...existing,
    ...patch,
    name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
  };
  if (!hydrated) pending.set(id, { kind: 'set', backdrop: updated });
  backdrops = backdrops.map(b => (b.id === id ? updated : b));
  emit();
  store.save(backdrops);
}

export function deleteCustomBackdrop(id: CustomBackdropId): void {
  if (!hydrated) pending.set(id, { kind: 'delete' });
  if (!backdrops.some(b => b.id === id)) return;
  backdrops = backdrops.filter(b => b.id !== id);
  emit();
  store.save(backdrops);
}

export function getCustomBackdrop(id: string): CustomBackdrop | undefined {
  return backdrops.find(b => b.id === id);
}

export function useCustomBackdrops(): CustomBackdrop[] {
  return useSyncExternalStore(subscribe, () => backdrops);
}

function isCustomBackdrop(value: unknown): value is CustomBackdrop {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === 'string' &&
    record.id.startsWith('custom:') &&
    typeof record.name === 'string' &&
    typeof record.uri === 'string' &&
    record.uri.length > 0
  );
}

async function hydrate(): Promise<void> {
  const stored = await store.load();
  const hadPending = pending.size > 0;
  if (Array.isArray(stored)) {
    const map = new Map<string, CustomBackdrop>();
    for (const item of stored) {
      if (isCustomBackdrop(item)) map.set(item.id, item);
    }
    for (const [id, op] of pending) {
      if (op.kind === 'delete') {
        map.delete(id);
      } else if (op.kind === 'set') {
        map.set(id, op.backdrop);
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
    backdrops = [...map.values()];
  }
  hydrated = true;
  pending.clear();
  emit();
  // Early edits raced the load; keep the merged result on disk.
  if (hadPending) store.save(backdrops);
}

hydrate().catch(() => {});
