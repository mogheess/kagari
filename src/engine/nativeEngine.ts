/**
 * Thin wrapper over the native Kotlin module `ManhwaEngine`.
 *
 * The native side returns JSON strings (keeps the bridge contract simple and
 * mirrors the "JSON-like data" design); this layer parses them into typed DTOs.
 * Returns `null` when the native module is unavailable so the selector
 * (`engine/index.ts`) can fall back to the no-op engine — there is no mock data.
 */
import { DeviceEventEmitter, NativeModules } from 'react-native';
import type {
  Engine,
  ExtensionDto,
  SourceDto,
  MangaDto,
  MangasPageDto,
  BackgroundInboxDto,
  ExtensionCrashDto,
  RelatedMangaDto,
  ChapterDto,
  PageDto,
  ImageRequestDto,
  ImageFileDto,
  FilterDto,
  RepoDto,
  AvailableExtensionDto,
  MihonBackupDto,
  DownloadMeta,
  StorageLocation,
  UserAgentInfo,
  WebViewInfo,
} from './types';
import { fetchAllRepos } from './repoClient';

interface ManhwaEngineNative {
  reload(): Promise<void>;
  listExtensions(): Promise<string>;
  listSources(): Promise<string>;
  listRepos(): Promise<string>;
  addRepo(url: string): Promise<void>;
  removeRepo(url: string): Promise<void>;
  installExtension(apkUrl: string, pkg: string): Promise<void>;
  uninstallExtension(pkg: string): Promise<void>;
  installApk(uri: string): Promise<void>;
  trustSignature(pkg: string, certSha256: string): Promise<void>;
  setRepoSigningKeys(keysJson: string): Promise<string>;
  getPopular(sourceId: string, page: number): Promise<string>;
  getLatest(sourceId: string, page: number): Promise<string>;
  search(sourceId: string, query: string, page: number, filtersJson: string): Promise<string>;
  getFilters(sourceId: string): Promise<string>;
  getMangaDetails(sourceId: string, mangaUrl: string, memoJson: string | null): Promise<string>;
  getMangaWebUrl(sourceId: string, mangaUrl: string): Promise<string>;
  getRelatedManga(
    sourceId: string,
    mangaUrl: string,
    title: string,
    memoJson: string | null,
  ): Promise<string>;
  getChapters(sourceId: string, mangaUrl: string, memoJson: string | null): Promise<string>;
  getPages(sourceId: string, chapterUrl: string, memoJson: string | null): Promise<string>;
  resolveImage(sourceId: string, pageJson: string): Promise<string>;
  fetchImage(sourceId: string, pageJson: string, forceRefresh: boolean): Promise<string>;
  fetchCover(sourceId: string, url: string): Promise<string>;
  pickCoverImage?(): Promise<string | null>;
  saveCustomCover?(uri: string, key: string): Promise<string>;
  downloadPage(sourceId: string, chapterUrl: string, pageJson: string, metaJson: string | null): Promise<string>;
  migrateDownloadedChapter?(sourceId: string, chapterUrl: string, metaJson: string): Promise<string>;
  getDownloadedSizes?(keysJson: string): Promise<string>;
  getStorageLocation?(): Promise<string>;
  pickStorageLocation?(): Promise<string | null>;
  clearStorageLocation?(): Promise<void>;
  fetchDownloadedImage(sourceId: string, chapterUrl: string, pageIndex: number): Promise<string>;
  deleteDownloadedChapter(sourceId: string, chapterUrl: string): Promise<void>;
  pickMihonBackup(): Promise<string | null>;
  importMihonBackup(uri: string): Promise<string>;
  renderTierListImage(exportJson: string): Promise<string>;
  saveImageToGallery(uri: string): Promise<string>;
  shareImage(uri: string): Promise<void>;
  openInWebView(url: string): Promise<boolean | null>;
  getSupportedAbis(): Promise<string>;
  getDeviceLanguages?(): Promise<string>;
  setKeepScreenOn(enabled: boolean): Promise<void>;
  setBackgroundUpdates(intervalHours: number, wifiOnly: boolean, chargingOnly: boolean): Promise<string>;
  takeBackgroundUpdates(): Promise<string>;
  takeExtensionCrashes(): Promise<string>;
  setDownloadActivity?(activityJson: string | null): Promise<string>;
  exportMihonBackup(requestJson: string, fileName: string): Promise<string>;
  shareBackup(uri: string, fileName: string): Promise<void>;
  clearCookies?(): Promise<string>;
  clearWebViewData?(): Promise<string>;
  getWebViewInfo?(): Promise<string>;
  getUserAgent?(): Promise<string>;
  setUserAgent?(userAgent: string | null): Promise<string>;
}

const Native = NativeModules.ManhwaEngine as ManhwaEngineNative | undefined;

function parse<T>(json: string): T {
  return JSON.parse(json) as T;
}

export function createNativeEngine(): Engine | null {
  if (!Native) return null;

  return {
    isNative: true,

    async reload() {
      if (typeof Native.reload !== 'function') return;
      await Native.reload();
    },
    async listExtensions() {
      return parse<ExtensionDto[]>(await Native.listExtensions());
    },
    async listSources() {
      return parse<SourceDto[]>(await Native.listSources());
    },
    async listRepos() {
      if (typeof Native.listRepos !== 'function') return [];
      return parse<RepoDto[]>(await Native.listRepos());
    },
    addRepo(url: string) {
      return Native.addRepo(url);
    },
    removeRepo(url: string) {
      if (typeof Native.removeRepo !== 'function') return Promise.resolve();
      return Native.removeRepo(url);
    },
    async getAvailableExtensions() {
      if (typeof Native.listRepos !== 'function') return [];
      // Repos are owned by native; fetch their indexes here (fetch + parse in JS).
      const repos = parse<RepoDto[]>(await Native.listRepos());
      const installed = new Set(
        parse<ExtensionDto[]>(await Native.listExtensions()).map(e => e.pkg),
      );
      return fetchAllRepos(repos, pkg => installed.has(pkg));
    },
    installExtension(ext: AvailableExtensionDto) {
      if (typeof Native.installExtension !== 'function') return Promise.resolve();
      return Native.installExtension(ext.apkUrl, ext.pkg);
    },
    uninstallExtension(pkg: string) {
      if (typeof Native.uninstallExtension !== 'function') return Promise.resolve();
      return Native.uninstallExtension(pkg);
    },
    installApk(uri: string) {
      return Native.installApk(uri);
    },
    trustSignature(pkg: string, certSha256: string) {
      return Native.trustSignature(pkg, certSha256);
    },
    async setRepoSigningKeys(keys: Record<string, string>) {
      // An older native build trusts on first sight and has nothing to record.
      if (typeof Native.setRepoSigningKeys !== 'function') return false;
      return (await Native.setRepoSigningKeys(JSON.stringify(keys))) === 'true';
    },
    async getPopular(sourceId, page) {
      return parse<MangasPageDto>(await Native.getPopular(sourceId, page));
    },
    async getLatest(sourceId, page) {
      return parse<MangasPageDto>(await Native.getLatest(sourceId, page));
    },
    async search(sourceId, query, page, filters?: FilterDto[]) {
      return parse<MangasPageDto>(
        await Native.search(sourceId, query, page, JSON.stringify(filters ?? [])),
      );
    },
    async getFilters(sourceId) {
      return parse<FilterDto[]>(await Native.getFilters(sourceId));
    },
    async getMangaDetails(sourceId, mangaUrl, memo?: string) {
      return parse<MangaDto>(await Native.getMangaDetails(sourceId, mangaUrl, memo ?? null));
    },
    async getRelatedManga(sourceId, mangaUrl, title, memo) {
      // An older native build has no related lookup; searching still works.
      if (typeof Native.getRelatedManga !== 'function') return { mangas: null, searchAllowed: true };
      return parse<RelatedMangaDto>(
        await Native.getRelatedManga(sourceId, mangaUrl, title, memo ?? null),
      );
    },
    async getMangaWebUrl(sourceId, mangaUrl) {
      if (typeof Native.getMangaWebUrl !== 'function') return '';
      return await Native.getMangaWebUrl(sourceId, mangaUrl);
    },
    async getChapters(sourceId, mangaUrl, memo?: string) {
      return parse<ChapterDto[]>(await Native.getChapters(sourceId, mangaUrl, memo ?? null));
    },
    async getPages(sourceId, chapterUrl, memo?: string) {
      return parse<PageDto[]>(await Native.getPages(sourceId, chapterUrl, memo ?? null));
    },
    async resolveImage(sourceId, page: PageDto) {
      return parse<ImageRequestDto>(
        await Native.resolveImage(sourceId, JSON.stringify(page)),
      );
    },
    async fetchImage(sourceId, page: PageDto, forceRefresh = false) {
      if (typeof Native.fetchImage !== 'function') {
        throw new Error('Native image fetching is unavailable on this build.');
      }
      return parse<ImageFileDto>(
        await Native.fetchImage(sourceId, JSON.stringify(page), forceRefresh),
      );
    },
    async fetchCover(sourceId, url: string) {
      // Fall back to the raw url on older builds without the native method.
      if (typeof Native.fetchCover !== 'function') return url;
      return await Native.fetchCover(sourceId, url);
    },
    async pickCoverImage() {
      if (typeof Native.pickCoverImage !== 'function') return null;
      return await Native.pickCoverImage();
    },
    async saveCustomCover(uri: string, key: string) {
      if (typeof Native.saveCustomCover !== 'function') {
        throw new Error('Custom covers need a newer build of the app.');
      }
      // Native names the file after this key, and strings are cut at a NUL on
      // the way there: with the usual `sourceId\0url` key, every title of a
      // source shared one file and each new cover deleted the last.
      return await Native.saveCustomCover(uri, key.split('\0').join('|'));
    },
    async downloadPage(sourceId, chapterUrl, page: PageDto, meta?: DownloadMeta) {
      if (typeof Native.downloadPage !== 'function') {
        throw new Error('Downloads are unavailable on this build.');
      }
      return Native.downloadPage(
        sourceId,
        chapterUrl,
        JSON.stringify(page),
        meta ? JSON.stringify(meta) : null,
      );
    },
    async getDownloadedSizes(keys) {
      if (keys.length === 0) return [];
      if (typeof Native.getDownloadedSizes !== 'function') return keys.map(() => 0);
      return parse<number[]>(await Native.getDownloadedSizes(JSON.stringify(keys)));
    },
    async migrateDownloadedChapter(sourceId, chapterUrl, meta) {
      if (typeof Native.migrateDownloadedChapter !== 'function') return 0;
      const moved = await Native.migrateDownloadedChapter(sourceId, chapterUrl, JSON.stringify(meta));
      return Number.parseInt(moved, 10) || 0;
    },
    async getStorageLocation() {
      if (typeof Native.getStorageLocation !== 'function') return null;
      return parse<StorageLocation | null>(await Native.getStorageLocation());
    },
    async pickStorageLocation() {
      if (typeof Native.pickStorageLocation !== 'function') return null;
      const raw = await Native.pickStorageLocation();
      return raw ? parse<StorageLocation>(raw) : null;
    },
    async clearStorageLocation() {
      if (typeof Native.clearStorageLocation !== 'function') return;
      await Native.clearStorageLocation();
    },
    async fetchDownloadedImage(sourceId, chapterUrl, pageIndex) {
      if (typeof Native.fetchDownloadedImage !== 'function') {
        throw new Error('Downloads are unavailable on this build.');
      }
      return parse<ImageFileDto>(
        await Native.fetchDownloadedImage(sourceId, chapterUrl, pageIndex),
      );
    },
    async deleteDownloadedChapter(sourceId, chapterUrl) {
      if (typeof Native.deleteDownloadedChapter !== 'function') return;
      await Native.deleteDownloadedChapter(sourceId, chapterUrl);
    },
    async pickMihonBackup() {
      if (typeof Native.pickMihonBackup !== 'function') return null;
      return await Native.pickMihonBackup();
    },
    async importMihonBackup(uri) {
      return parse<MihonBackupDto>(await Native.importMihonBackup(uri));
    },
    async renderTierListImage(exportData) {
      if (typeof Native.renderTierListImage !== 'function') {
        throw new Error('Tier list export is unavailable on this build.');
      }
      return Native.renderTierListImage(JSON.stringify(exportData));
    },
    async saveImageToGallery(uri: string) {
      if (typeof Native.saveImageToGallery !== 'function') {
        throw new Error('Saving images is unavailable on this build.');
      }
      return Native.saveImageToGallery(uri);
    },
    async shareImage(uri: string) {
      if (typeof Native.shareImage !== 'function') {
        throw new Error('Sharing images is unavailable on this build.');
      }
      await Native.shareImage(uri);
    },
    async exportMihonBackup(request: unknown, fileName: string) {
      if (typeof Native.exportMihonBackup !== 'function') {
        throw new Error('Backup export is unavailable on this build.');
      }
      return parse<{ uri: string; fileName: string; bytes: number; mangaCount: number }>(
        await Native.exportMihonBackup(JSON.stringify(request), fileName),
      );
    },
    async shareBackup(uri: string, fileName: string) {
      if (typeof Native.shareBackup !== 'function') return;
      await Native.shareBackup(uri, fileName);
    },
    async setBackgroundUpdates(intervalHours: number, wifiOnly: boolean, chargingOnly: boolean) {
      if (typeof Native.setBackgroundUpdates !== 'function') return;
      await Native.setBackgroundUpdates(intervalHours, wifiOnly, chargingOnly);
    },
    async setDownloadActivity(activity) {
      if (typeof Native.setDownloadActivity !== 'function') return;
      await Native.setDownloadActivity(activity ? JSON.stringify(activity) : null);
    },
    onDownloadsPauseRequested(listener) {
      const sub = DeviceEventEmitter.addListener('KagariDownloadsPause', listener);
      return () => sub.remove();
    },
    async takeBackgroundUpdates() {
      if (typeof Native.takeBackgroundUpdates !== 'function') return { updates: [], snapshots: {} };
      return parse<BackgroundInboxDto>(await Native.takeBackgroundUpdates());
    },
    async takeExtensionCrashes() {
      if (typeof Native.takeExtensionCrashes !== 'function') return [];
      return parse<ExtensionCrashDto[]>(await Native.takeExtensionCrashes());
    },
    onExtensionCrash(listener) {
      const sub = DeviceEventEmitter.addListener('KagariExtensionCrash', listener);
      return () => sub.remove();
    },
    async getDeviceLanguages() {
      if (typeof Native.getDeviceLanguages !== 'function') return [];
      return parse<string[]>(await Native.getDeviceLanguages());
    },
    async getSupportedAbis() {
      if (typeof Native.getSupportedAbis !== 'function') return [];
      return parse<string[]>(await Native.getSupportedAbis());
    },
    async setKeepScreenOn(enabled: boolean) {
      // Older builds lack the method; keeping the screen on is optional.
      if (typeof Native.setKeepScreenOn !== 'function') return;
      await Native.setKeepScreenOn(enabled);
    },
    async clearCookies() {
      if (typeof Native.clearCookies !== 'function') {
        throw new Error('Clearing cookies needs a newer build of the app.');
      }
      await Native.clearCookies();
    },
    async clearWebViewData() {
      if (typeof Native.clearWebViewData !== 'function') {
        throw new Error('Clearing WebView data needs a newer build of the app.');
      }
      await Native.clearWebViewData();
    },
    async getWebViewInfo() {
      if (typeof Native.getWebViewInfo !== 'function') return null;
      return parse<WebViewInfo>(await Native.getWebViewInfo());
    },
    async getUserAgent() {
      if (typeof Native.getUserAgent !== 'function') return null;
      return parse<UserAgentInfo>(await Native.getUserAgent());
    },
    async setUserAgent(userAgent: string | null) {
      if (typeof Native.setUserAgent !== 'function') {
        throw new Error('Setting the user agent needs a newer build of the app.');
      }
      return parse<UserAgentInfo>(await Native.setUserAgent(userAgent));
    },
    async openInWebView(url: string) {
      if (typeof Native.openInWebView !== 'function') {
        throw new Error('In-app WebView is unavailable on this build.');
      }
      // Builds before 0.7 resolved with nothing as soon as the WebView opened.
      return (await Native.openInWebView(url)) === true;
    },
  };
}
