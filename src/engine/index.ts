/**
 * Engine selector — extensions only.
 *
 * The app talks exclusively to the native Kotlin extension engine, which loads
 * installed extension APKs. There is no demo/mock data: every list, detail and
 * page comes from a real source. When the native module isn't present (e.g. a
 * JS-only dev environment) a no-op engine is returned so the UI degrades to
 * empty states instead of crashing.
 */
import { createNativeEngine } from './nativeEngine';
import type { Engine } from './types';

let instance: Engine | null = null;

/** Whether the real native Kotlin module is present on this build/device. */
export function isNativeAvailable(): boolean {
  return createNativeEngine() !== null;
}

const UNAVAILABLE = 'Extension engine unavailable on this build.';

function createUnavailableEngine(): Engine {
  const reject = () => Promise.reject(new Error(UNAVAILABLE));
  return {
    isNative: false,
    reload: () => Promise.resolve(),
    listExtensions: () => Promise.resolve([]),
    listSources: () => Promise.resolve([]),
    trustSignature: reject,
    setRepoSigningKeys: () => Promise.resolve(false),
    listRepos: () => Promise.resolve([]),
    addRepo: reject,
    removeRepo: () => Promise.resolve(),
    getAvailableExtensions: () => Promise.resolve([]),
    installExtension: reject,
    uninstallExtension: () => Promise.resolve(),
    installApk: reject,
    getPopular: () => Promise.resolve({ manga: [], hasNextPage: false }),
    getLatest: () => Promise.resolve({ manga: [], hasNextPage: false }),
    search: () => Promise.resolve({ manga: [], hasNextPage: false }),
    getFilters: () => Promise.resolve([]),
    getMangaDetails: reject,
    getMangaWebUrl: () => Promise.resolve(''),
    getRelatedManga: () => Promise.resolve({ mangas: null, searchAllowed: false }),
    getChapters: () => Promise.resolve([]),
    getPages: () => Promise.resolve([]),
    resolveImage: reject,
    fetchImage: reject,
    fetchCover: (_sourceId: string, url: string) => Promise.resolve(url),
    pickCoverImage: () => Promise.resolve(null),
    saveCustomCover: reject,
    downloadPage: reject,
    migrateDownloadedChapter: () => Promise.resolve(0),
    getDownloadedSizes: (keys: readonly unknown[]) => Promise.resolve(keys.map(() => 0)),
    fetchDownloadedImage: reject,
    deleteDownloadedChapter: () => Promise.resolve(),
    getStorageLocation: () => Promise.resolve(null),
    pickStorageLocation: () => Promise.resolve(null),
    clearStorageLocation: () => Promise.resolve(),
    pickMihonBackup: () => Promise.resolve(null),
    importMihonBackup: reject,
    renderTierListImage: reject,
    saveImageToGallery: reject,
    shareImage: reject,
    exportMihonBackup: reject,
    shareBackup: reject,
    getSupportedAbis: () => Promise.resolve([]),
    getDeviceLanguages: () => Promise.resolve([]),
    setKeepScreenOn: () => Promise.resolve(),
    setBackgroundUpdates: () => Promise.resolve(),
    setDownloadActivity: () => Promise.resolve(),
    onDownloadsPauseRequested: () => () => {},
    takeBackgroundUpdates: () => Promise.resolve({ updates: [], snapshots: {} }),
    takeExtensionCrashes: () => Promise.resolve([]),
    onExtensionCrash: () => () => {},
    openInWebView: reject,
    clearCookies: reject,
    clearWebViewData: reject,
    getWebViewInfo: () => Promise.resolve(null),
    getUserAgent: () => Promise.resolve(null),
    setUserAgent: reject,
  };
}

export function getEngine(): Engine {
  if (instance) return instance;
  instance = createNativeEngine() ?? createUnavailableEngine();
  if (__DEV__) {
    // eslint-disable-next-line no-console
    console.log(`[engine] ${instance.isNative ? 'native Kotlin engine' : 'NO native engine (empty)'}`);
  }
  return instance;
}

export * from './types';
