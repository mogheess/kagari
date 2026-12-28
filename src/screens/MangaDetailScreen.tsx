import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  FlatList,
  type ListRenderItem,
  type LayoutChangeEvent,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  Alert,
  BackHandler,
  RefreshControl,
  ToastAndroid,
  useWindowDimensions,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import Clipboard from '@react-native-clipboard/clipboard';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSources, useSourcesLoaded } from '../sources/sourcesStore';
import { needsHumanCheck } from '../engine/errors';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useTheme } from '../theme/ThemeProvider';
import { useAsync } from '../hooks/useAsync';
import { getEngine } from '../engine';
import { peekManga, loadMangaDetails, loadChapters, invalidateManga } from '../engine/mangaCache';
import { Icon, type IconName } from '../components/Icon';
import { Skeleton } from '../components/Skeleton';
import { Markdown } from '../components/Markdown';
import { RemoteImage } from '../components/RemoteImage';
import { CategoryAssignSheet } from '../components/CategoryAssignSheet';
import { SourcePickerSheet } from '../components/SourcePickerSheet';
import { SimilarTitles } from '../components/SimilarTitles';
import { seededColor, withAlpha } from '../utils/color';
import {
  toggleFavorite,
  useFavorite,
  setMangaCategories,
  updateFavoriteMetadata,
  findFavoritesByTitle,
  favoriteToManga,
  type FavoriteManga,
} from '../library/favorites';
import { useCategories } from '../library/categories';
import { recordRead } from '../library/history';
import { planMigration, migrateManga, type MigrationPlan } from '../library/migrate';
import {
  useChapterProgress,
  chapterKey,
  setChaptersRead,
  type ChapterProgress,
} from '../library/chapterProgress';
import {
  useDownloadEntry,
  useDownloads,
  downloadedChapterList,
  enqueueDownload,
  enqueueDownloads,
  removeDownload,
  retryDownload,
} from '../library/downloads';
import { offerToAddToLibrary } from '../library/downloadsLibrary';
import { reconcileChapterUrls } from '../library/chapterReconcile';
import { withDroppedDownloads } from '../library/droppedChapters';
import { FastScroller, type FastScrollerHandle } from '../components/FastScroller';
import { BottomSheet } from '../components/BottomSheet';
import type { RootStackParamList } from '../navigation/types';
import { cleanScanlator } from '../utils/scanlator';
import {
  scanlatorGroups,
  setHiddenScanlators,
  useHiddenScanlators,
  withoutHiddenScanlators,
} from '../library/scanlatorFilters';
import { setOldestFirst, useOldestFirst } from '../library/chapterSort';
import {
  clearMangaCover,
  mangaCoverKey,
  setMangaCover,
  useCustomCover,
  useMangaCovers,
} from '../library/mangaCovers';
import type { MangaDto, ChapterDto } from '../engine/types';

function notify(message: string): void {
  ToastAndroid.show(message, ToastAndroid.SHORT);
}

/**
 * Picks the chapter to open for "Resume": the earliest chapter that hasn't been
 * read to the end, resuming mid-chapter when there's saved page progress. Falls
 * back to the first chapter (nothing read) or the newest (everything read).
 * `chaptersNewestFirst` is the source order (newest first), as rendered.
 */
function pickResume(
  chaptersNewestFirst: ChapterDto[],
  progress: Record<string, ChapterProgress>,
  sourceId: string,
): { chapter: ChapterDto; page: number; resuming: boolean } | null {
  if (chaptersNewestFirst.length === 0) return null;
  const oldestFirst = [...chaptersNewestFirst].reverse();
  let anyProgress = false;
  let firstUnread: { chapter: ChapterDto; prog?: ChapterProgress } | null = null;
  for (const chapter of oldestFirst) {
    const prog = progress[chapterKey(sourceId, chapter.url)];
    if (prog && (prog.read || prog.lastPage > 0)) anyProgress = true;
    if (!firstUnread && (!prog || !prog.read)) firstUnread = { chapter, prog };
  }
  const target = firstUnread ?? { chapter: oldestFirst[oldestFirst.length - 1], prog: undefined };
  const page =
    target.prog && !target.prog.read && target.prog.lastPage > 1 ? target.prog.lastPage - 1 : 0;
  return { chapter: target.chapter, page, resuming: anyProgress };
}

type Nav = NativeStackNavigationProp<RootStackParamList>;
type DetailRoute = RouteProp<RootStackParamList, 'MangaDetail'>;

function formatDate(ms: number): string {
  if (!ms) return '';
  return new Date(ms).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

function formatProgress(p: ChapterProgress): string {
  return p.pageCount > 0 ? `Page ${p.lastPage} / ${p.pageCount}` : `Page ${p.lastPage}`;
}

export function MangaDetailScreen() {
  // This screen is about one title, so its chrome takes colour from that cover.
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<Nav>();
  const { params } = useRoute<DetailRoute>();
  const { width } = useWindowDimensions();

  const [expanded, setExpanded] = useState(false);
  const [catSheet, setCatSheet] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const sortAsc = useOldestFirst(params.sourceId, params.mangaUrl);
  const [sourceSheet, setSourceSheet] = useState(false);
  const [coverSheet, setCoverSheet] = useState(false);
  const [coverBusy, setCoverBusy] = useState(false);
  const customCover = useCustomCover(params.sourceId, params.mangaUrl);
  const [migratePick, setMigratePick] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const [migrateTarget, setMigrateTarget] = useState<{
    to: MangaDto;
    toChapters: ChapterDto[];
    toSourceName?: string;
    plan: MigrationPlan;
  } | null>(null);
  // Search results for "migrate to another source" — the user picks the right
  // match instead of the app silently taking the first hit.
  const [migrateResults, setMigrateResults] = useState<{
    sourceId: string;
    sourceName?: string;
    query: string;
    results: MangaDto[];
  } | null>(null);
  // Candidate library copies for the duplicate-add prompt (same title, other
  // sources). The user picks which copy to migrate from.
  const [dupPrompt, setDupPrompt] = useState<FavoriteManga[] | null>(null);

  // Chapter selection. Long-pressing a row enters selection mode; a second
  // long-press extends from the anchor so a run of chapters is two gestures.
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [bulkSheet, setBulkSheet] = useState(false);
  const selecting = selected.size > 0;

  // Geometry for the fast-scroll thumb.
  const listRef = useRef<FlatList<ChapterDto> | null>(null);
  const scrollListTo = useCallback((y: number) => {
    listRef.current?.scrollToOffset({ offset: y, animated: false });
  }, []);
  const fastScrollerRef = useRef<FastScrollerHandle | null>(null);
  const [contentHeight, setContentHeight] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);

  const cached = peekManga(params.sourceId, params.mangaUrl);
  const { data: details, reload: reloadDetails } = useAsync<MangaDto>(
    () => loadMangaDetails(params.sourceId, params.mangaUrl, params.preview?.memo),
    [params.sourceId, params.mangaUrl],
    cached.details,
  );
  const {
    data: liveChapters,
    loading: chaptersLoading,
    error: chaptersError,
    reload: reloadChapters,
  } = useAsync<ChapterDto[]>(
    () => loadChapters(params.sourceId, params.mangaUrl, params.preview?.memo),
    [params.sourceId, params.mangaUrl],
    cached.chapters,
  );

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    invalidateManga(params.sourceId, params.mangaUrl);
    reloadDetails();
    reloadChapters();
    // The reloads resolve quickly; release the spinner after a short beat.
    setTimeout(() => setRefreshing(false), 700);
  }, [params.sourceId, params.mangaUrl, reloadDetails, reloadChapters]);

  // Prefer freshly fetched details, but never let a live fetch that omits the
  // cover/author (common) wipe what we already had from the library/import
  // preview. Identity fields still come from details.
  const manga = useMemo<MangaDto | undefined>(() => {
    if (!details) return params.preview;
    if (!params.preview) return details;
    return {
      ...details,
      title: details.title || params.preview.title,
      thumbnailUrl: details.thumbnailUrl ?? params.preview.thumbnailUrl,
      author: details.author ?? params.preview.author,
      artist: details.artist ?? params.preview.artist,
    };
  }, [details, params.preview]);

  const coverUri = customCover ?? manga?.thumbnailUrl;
  const tint = seededColor(coverUri ?? manga?.title ?? 'x', 0.5, 0.32);
  const backdropHeight = Math.round(width * 0.78);
  const progressMap = useChapterProgress();
  const favorite = useFavorite(params.sourceId, params.mangaUrl);
  const favorited = favorite != null;
  const categories = useCategories();
  const assignedNames = categories
    .filter(c => favorite?.categoryIds.includes(c.id))
    .map(c => c.name);

  useEffect(() => {
    if (!favorite || !manga) return;
    updateFavoriteMetadata(params.sourceId, params.mangaUrl, {
      title: manga.title,
      thumbnailUrl: manga.thumbnailUrl,
      author: manga.author,
      artist: manga.artist,
      memo: manga.memo,
    });
  }, [favorite, manga, params.sourceId, params.mangaUrl]);

  const allSources = useSources();
  const sourcesLoaded = useSourcesLoaded();
  const sources = sourcesLoaded ? allSources : undefined;
  const sourceName = sources?.find(s => s.id === params.sourceId)?.name;
  // Once the source list has loaded, a missing id means the extension that owns
  // this title isn't installed — the usual reason an imported manga shows a cover
  // but no chapters. Surface that instead of a silent empty list.
  const sourceMissing = sources != null && !sources.some(s => s.id === params.sourceId);
  const otherSourceCount = (sources ?? []).filter(s => s.id !== params.sourceId).length;

  // Downloaded chapters belong to the title, as in Mihon. When the source can't
  // list chapters (offline, blocked, or its extension isn't installed) the
  // downloaded ones stand in, so they stay readable, in order, without it.
  const allDownloads = useDownloads();
  const downloadedHere = useMemo(
    () => downloadedChapterList(allDownloads, params.sourceId, params.mangaUrl),
    [allDownloads, params.sourceId, params.mangaUrl],
  );
  // The list whose renamed chapters have been matched to their downloads.
  const [reconciled, setReconciled] = useState<ChapterDto[] | null>(null);
  useEffect(() => {
    if (!liveChapters) return;
    let active = true;
    reconcileChapterUrls(params.sourceId, params.mangaUrl, liveChapters)
      .catch(() => 0)
      .then(() => {
        if (active) setReconciled(liveChapters);
      });
    return () => {
      active = false;
    };
    // Again as downloads finish: one still running is left alone until then.
  }, [liveChapters, params.sourceId, params.mangaUrl, downloadedHere.length]);
  const downloadedUrls = useMemo(() => new Set(downloadedHere.map(c => c.url)), [downloadedHere]);
  const offlineOnly =
    !liveChapters && (!!chaptersError || sourceMissing) && downloadedHere.length > 0;
  const listedChapters = liveChapters ?? (offlineOnly ? downloadedHere : undefined);
  // Downloads the source no longer lists keep their row. Only once renamed
  // chapters are matched: until then their downloads look dropped too.
  const {
    chapters,
    dropped,
    superseded,
  } = useMemo(
    () =>
      withDroppedDownloads(
        listedChapters ?? [],
        liveChapters && reconciled === liveChapters ? downloadedHere : [],
      ),
    [listedChapters, liveChapters, reconciled, downloadedHere],
  );
  // Groups hidden on this title leave every list below except migration,
  // which carries over the whole title as the source lists it.
  const hiddenGroups = useHiddenScanlators(params.sourceId, params.mangaUrl);
  const groups = useMemo(() => scanlatorGroups(chapters), [chapters]);
  const groupChapters = useMemo(
    () => (listedChapters ? withoutHiddenScanlators(chapters, hiddenGroups) : undefined),
    [listedChapters, chapters, hiddenGroups],
  );
  const [downloadedOnly, setDownloadedOnly] = useState(false);
  const filterDownloaded = downloadedOnly && !offlineOnly && downloadedHere.length > 0;

  // The chapters the filters leave, in source (newest-first) order. The
  // reader reads on through these, so a Downloaded filter doesn't continue
  // into a chapter that isn't downloaded.
  const filteredChapters = useMemo(
    () =>
      filterDownloaded
        ? (groupChapters ?? []).filter(c => downloadedUrls.has(c.url))
        : groupChapters ?? [],
    [groupChapters, filterDownloaded, downloadedUrls],
  );
  // The sort toggle flips the display only; resume always walks true reading
  // order.
  const displayedChapters = useMemo(
    () => (sortAsc ? [...filteredChapters].reverse() : filteredChapters),
    [filteredChapters, sortAsc],
  );
  // An old copy of a chapter that's still listed isn't one to go back to.
  const resume = useMemo(
    () =>
      pickResume(
        (groupChapters ?? []).filter(c => !superseded.has(c.url)),
        progressMap,
        params.sourceId,
      ),
    [groupChapters, superseded, progressMap, params.sourceId],
  );

  /** Chapters with no read flag, in source (newest-first) order. */
  const unreadChapters = useMemo(
    () =>
      (groupChapters ?? []).filter(
        ch => !progressMap[chapterKey(params.sourceId, ch.url)]?.read,
      ),
    [groupChapters, progressMap, params.sourceId],
  );

  // Bulk downloads keep the order the chapters are shown in, so with "Oldest
  // first" selected the queue starts from the oldest chapter.
  const downloadOrder = useCallback(
    (list: ChapterDto[]) => (sortAsc ? [...list].reverse() : list),
    [sortAsc],
  );

  const clearSelection = useCallback(() => {
    setSelected(new Set());
    setAnchor(null);
  }, []);

  // Back exits selection first, the screen second — leaving the manga with a
  // selection still active would silently discard it.
  useEffect(() => {
    if (!selecting) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      clearSelection();
      return true;
    });
    return () => sub.remove();
  }, [selecting, clearSelection]);

  const toggleSelect = useCallback((url: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(url)) next.delete(url);
      else next.add(url);
      return next;
    });
    setAnchor(url);
  }, []);

  /** Adds every row between the anchor and `url`, inclusive, in display order. */
  const selectRangeTo = useCallback(
    (url: string) => {
      const from = displayedChapters.findIndex(c => c.url === anchor);
      const to = displayedChapters.findIndex(c => c.url === url);
      if (from < 0 || to < 0) {
        toggleSelect(url);
        return;
      }
      const [lo, hi] = from <= to ? [from, to] : [to, from];
      setSelected(prev => {
        const next = new Set(prev);
        for (let i = lo; i <= hi; i += 1) next.add(displayedChapters[i].url);
        return next;
      });
      setAnchor(url);
    },
    [anchor, displayedChapters, toggleSelect],
  );

  const onChapterPress = useCallback(
    (ch: ChapterDto) => {
      if (selecting) toggleSelect(ch.url);
      else openReader(ch);
    },
    // openReader closes over navigation/manga, both stable enough for a tap,
    // and the chapter lists it hands the reader.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selecting, toggleSelect, manga, groupChapters, filteredChapters],
  );

  const onChapterLongPress = useCallback(
    (ch: ChapterDto) => {
      if (selecting && anchor) selectRangeTo(ch.url);
      else toggleSelect(ch.url);
    },
    [selecting, anchor, selectRangeTo, toggleSelect],
  );

  const selectAll = useCallback(() => {
    setSelected(new Set(displayedChapters.map(c => c.url)));
  }, [displayedChapters]);

  const markSelected = useCallback(
    (read: boolean) => {
      const urls = [...selected];
      const changed = setChaptersRead(params.sourceId, urls, read);
      clearSelection();
      notify(
        changed === 0
          ? `Already marked ${read ? 'read' : 'unread'}`
          : `Marked ${changed} chapter${changed === 1 ? '' : 's'} ${read ? 'read' : 'unread'}`,
      );
    },
    [selected, params.sourceId, clearSelection],
  );

  /** Queues `list` and reports how many were actually added. */
  const queueDownloads = useCallback(
    (list: ChapterDto[], label: string) => {
      if (!manga) return;
      if (list.length === 0) {
        notify(`No ${label} to download`);
        return;
      }
      const added = enqueueDownloads(manga, list);
      notify(
        added === 0
          ? `All ${label} are already downloaded or queued`
          : `Queued ${added} chapter${added === 1 ? '' : 's'}`,
      );
      if (added > 0) offerToAddToLibrary(manga);
    },
    [manga],
  );

  const deleteSelectedDownloads = useCallback(() => {
    const doomed = displayedChapters.filter(c => selected.has(c.url) && downloadedUrls.has(c.url));
    if (doomed.length === 0) {
      notify('None of these are downloaded');
      return;
    }
    Alert.alert(
      'Delete downloads',
      `Delete ${doomed.length} downloaded chapter${doomed.length === 1 ? '' : 's'}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            for (const c of doomed) removeDownload(c.sourceId, c.url);
            clearSelection();
          },
        },
      ],
    );
  }, [displayedChapters, selected, downloadedUrls, clearSelection]);

  const downloadSelected = useCallback(() => {
    const urls = selected;
    queueDownloads(
      displayedChapters.filter(c => urls.has(c.url)),
      'chapters',
    );
    clearSelection();
  }, [selected, displayedChapters, queueDownloads, clearSelection]);

  const onToggleCategory = (categoryId: string) => {
    if (!favorite) return;
    const next = favorite.categoryIds.includes(categoryId)
      ? favorite.categoryIds.filter(id => id !== categoryId)
      : [...favorite.categoryIds, categoryId];
    setMangaCategories(params.sourceId, params.mangaUrl, next);
  };

  const toggleGroup = (name: string) => {
    const isHidden = hiddenGroups.includes(name);
    if (!isHidden && groups.every(g => g.name === name || hiddenGroups.includes(g.name))) {
      notify('At least one group stays shown');
      return;
    }
    setHiddenScanlators(
      params.sourceId,
      params.mangaUrl,
      isHidden ? hiddenGroups.filter(g => g !== name) : [...hiddenGroups, name],
    );
  };

  const openReader = (chapter: ChapterDto, initialPage?: number) => {
    if (manga) recordRead(manga, chapter);
    navigation.navigate('Reader', {
      sourceId: params.sourceId,
      mangaUrl: params.mangaUrl,
      mangaTitle: manga?.title,
      mangaThumbnailUrl: manga?.thumbnailUrl,
      chapter,
      // Resume can pick a chapter the filters hide; that one reads on
      // through every chapter.
      chapters: filteredChapters.some(c => c.url === chapter.url)
        ? filteredChapters
        : groupChapters ?? [chapter],
      initialPage,
    });
  };

  const onPickCover = useCallback(async () => {
    setCoverSheet(false);
    try {
      const picked = await getEngine().pickCoverImage();
      if (!picked) return;
      setCoverBusy(true);
      const saved = await getEngine().saveCustomCover(
        picked,
        mangaCoverKey(params.sourceId, params.mangaUrl),
      );
      setMangaCover(params.sourceId, params.mangaUrl, saved);
      notify('Cover updated');
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Could not update cover');
    } finally {
      setCoverBusy(false);
    }
  }, [params.sourceId, params.mangaUrl]);

  const onResetCover = useCallback(() => {
    setCoverSheet(false);
    clearMangaCover(params.sourceId, params.mangaUrl);
    notify('Cover reset to default');
  }, [params.sourceId, params.mangaUrl]);

  const onOpenInBrowser = useCallback(async () => {
    setSourceSheet(false);
    try {
      const url = await getEngine().getMangaWebUrl(params.sourceId, params.mangaUrl);
      if (!url) {
        notify('No web address for this source');
        return;
      }
      const cleared = await getEngine().openInWebView(url);
      // Passed a Cloudflare check there: refetch without making the user tap Retry.
      if (cleared) onRefresh();
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Could not open the page');
    }
  }, [params.sourceId, params.mangaUrl, onRefresh]);

  // Step 1 of migrate-to-source: search the chosen source and show the matches
  // so the user can pick the correct title (sources often return near-matches,
  // sequels or the wrong language as the first hit).
  const onMigrateTo = useCallback(
    async (targetSourceId: string) => {
      setMigratePick(false);
      const fromManga = manga;
      if (!fromManga?.title) {
        notify('Title not loaded yet');
        return;
      }
      if (targetSourceId === params.sourceId) return;
      setMigrating(true);
      try {
        const result = await getEngine().search(targetSourceId, fromManga.title, 1);
        const results = result.manga.slice(0, 30);
        if (results.length === 0) {
          notify('No matches found on that source');
          return;
        }
        setMigrateResults({
          sourceId: targetSourceId,
          sourceName: sources?.find(s => s.id === targetSourceId)?.name,
          query: fromManga.title,
          results,
        });
      } catch (e) {
        notify(e instanceof Error ? e.message : 'Migration search failed');
      } finally {
        setMigrating(false);
      }
    },
    [manga, params.sourceId, sources],
  );

  // Step 2 of migrate-to-source: the user picked a match — load its chapters and
  // either open it (nothing to carry) or confirm the migration.
  const onPickMigrateResult = useCallback(
    async (match: MangaDto) => {
      const picked = migrateResults;
      setMigrateResults(null);
      const fromManga = manga;
      if (!picked || !fromManga) return;
      setMigrating(true);
      try {
        let toChapters: ChapterDto[] = [];
        try {
          toChapters = await loadChapters(picked.sourceId, match.url);
        } catch {
          toChapters = [];
        }
        const plan = planMigration(fromManga, listedChapters ?? [], match);
        if (!plan.hasData) {
          navigation.push('MangaDetail', {
            sourceId: picked.sourceId,
            mangaUrl: match.url,
            preview: match,
          });
          return;
        }
        setMigrateTarget({ to: match, toChapters, toSourceName: picked.sourceName, plan });
      } catch (e) {
        notify(e instanceof Error ? e.message : 'Could not load that title');
      } finally {
        setMigrating(false);
      }
    },
    [migrateResults, manga, listedChapters, navigation],
  );

  const confirmMigrate = useCallback(
    (replace: boolean) => {
      const target = migrateTarget;
      if (!target || !manga) return;
      const summary = migrateManga({
        from: manga,
        to: target.to,
        fromChapters: listedChapters ?? [],
        toChapters: target.toChapters,
        replace,
      });
      setMigrateTarget(null);
      const bits: string[] = [];
      if (summary.chaptersMatched > 0) bits.push(`${summary.chaptersMatched} chapters`);
      if (summary.favoriteMoved) bits.push('library');
      if (summary.historyMoved && bits.length === 0) bits.push('history');
      notify(bits.length ? `Migrated ${bits.join(' + ')}` : 'Migrated');
      navigation.push('MangaDetail', {
        sourceId: target.to.sourceId,
        mangaUrl: target.to.url,
        preview: target.to,
      });
    },
    [migrateTarget, manga, listedChapters, navigation],
  );

  // Adds the current title to the library, but first checks whether the same
  // title is already followed on another source — if so, defer to a prompt so
  // the user can migrate their progress here instead of silently duplicating.
  const addToLibrary = useCallback(() => {
    if (!manga) return;
    const dups = findFavoritesByTitle(manga.title, { sourceId: manga.sourceId, url: manga.url });
    if (dups.length > 0) {
      setDupPrompt(dups);
      return;
    }
    const nowFav = toggleFavorite(manga);
    if (nowFav && categories.length > 0) setCatSheet(true);
  }, [manga, categories.length]);

  // Mihon asks what to do with a title's downloads when it leaves the library;
  // otherwise they'd sit on the device with nothing pointing at them.
  const removeFromLibrary = useCallback(() => {
    if (!manga) return;
    const count = downloadedHere.length;
    if (count === 0) {
      toggleFavorite(manga);
      return;
    }
    Alert.alert(
      'Remove from library',
      `"${manga.title}" has ${count} downloaded chapter${count === 1 ? '' : 's'}.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Keep downloads', onPress: () => toggleFavorite(manga) },
        {
          text: 'Delete them',
          style: 'destructive',
          onPress: () => {
            for (const c of downloadedHere) removeDownload(c.sourceId, c.url);
            toggleFavorite(manga);
          },
        },
      ],
    );
  }, [manga, downloadedHere]);

  const onDupAddBoth = useCallback(() => {
    setDupPrompt(null);
    if (!manga) return;
    const nowFav = toggleFavorite(manga);
    if (nowFav && categories.length > 0) setCatSheet(true);
  }, [manga, categories.length]);

  // Migrate from the library copy the user picked in the duplicate prompt onto
  // this source, removing the old copy.
  const onDupMigrate = useCallback(
    async (existing: FavoriteManga) => {
      setDupPrompt(null);
      if (!manga) return;
      setMigrating(true);
      try {
        let fromChapters: ChapterDto[] = [];
        try {
          fromChapters = await loadChapters(existing.sourceId, existing.url);
        } catch {
          fromChapters = [];
        }
        const summary = migrateManga({
          from: favoriteToManga(existing),
          to: manga,
          fromChapters,
          toChapters: listedChapters ?? [],
          replace: true,
        });
        const bits: string[] = [];
        if (summary.chaptersMatched > 0) bits.push(`${summary.chaptersMatched} chapters`);
        if (summary.historyMoved && bits.length === 0) bits.push('history');
        notify(bits.length ? `Migrated here \u00B7 ${bits.join(' + ')}` : 'Migrated to this source');
      } catch (e) {
        notify(e instanceof Error ? e.message : 'Migration failed');
      } finally {
        setMigrating(false);
      }
    },
    [manga, listedChapters],
  );

  // Rows get stable handlers so a selection change only re-renders the rows
  // whose props changed, not every mounted row.
  const rowHandlers = useRef({ press: onChapterPress, longPress: onChapterLongPress });
  rowHandlers.current = { press: onChapterPress, longPress: onChapterLongPress };
  const onRowPress = useCallback((ch: ChapterDto) => rowHandlers.current.press(ch), []);
  const onRowLongPress = useCallback((ch: ChapterDto) => rowHandlers.current.longPress(ch), []);

  // Without getItemLayout a FlatList only sizes itself up to the last row it
  // has measured, so the fast-scroll thumb would see a fraction of the list.
  // Rows are one fixed height (single-line text), measured from the first.
  const [headerHeight, setHeaderHeight] = useState(0);
  const [rowHeight, setRowHeight] = useState(0);
  const onFirstRowLayout = useCallback((e: LayoutChangeEvent) => {
    const h = e.nativeEvent.layout.height;
    setRowHeight(prev => (Math.abs(prev - h) < 0.5 ? prev : h));
  }, []);
  const getChapterLayout = useMemo(
    () =>
      rowHeight > 0
        ? (_data: ArrayLike<ChapterDto> | null | undefined, index: number) => ({
            length: rowHeight,
            offset: headerHeight + rowHeight * index,
            index,
          })
        : undefined,
    [rowHeight, headerHeight],
  );

  const renderChapter = useCallback<ListRenderItem<ChapterDto>>(
    ({ item, index }) => (
      <ChapterRow
        onLayout={index === 0 ? onFirstRowLayout : undefined}
        chapter={item}
        progress={progressMap[chapterKey(params.sourceId, item.url)]}
        picked={selected.has(item.url)}
        selecting={selecting}
        manga={manga}
        dropped={dropped.has(item.url)}
        onPress={onRowPress}
        onLongPress={onRowLongPress}
      />
    ),
    [progressMap, params.sourceId, selected, selecting, manga, dropped, onRowPress, onRowLongPress, onFirstRowLayout],
  );
  const rowExtra = useMemo(
    () => ({ progressMap, selected, manga, dropped }),
    [progressMap, selected, manga, dropped],
  );

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <FlatList
        ref={listRef}
        data={displayedChapters}
        keyExtractor={chapterRowKey}
        renderItem={renderChapter}
        getItemLayout={getChapterLayout}
        extraData={rowExtra}
        // A few hundred rows is common and thousands happen (long-running
        // manhua); only mount what's near the viewport.
        initialNumToRender={14}
        maxToRenderPerBatch={20}
        windowSize={9}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 40 }}
        scrollEventThrottle={16}
        onScroll={e => fastScrollerRef.current?.onScroll(e.nativeEvent.contentOffset.y)}
        onContentSizeChange={(_w, h) => setContentHeight(h)}
        onLayout={e => setViewportHeight(e.nativeEvent.layout.height)}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={theme.colors.accent}
            colors={[theme.colors.accent]}
            progressBackgroundColor={theme.colors.surface}
            progressViewOffset={insets.top + 28}
          />
        }
        ListHeaderComponent={
          <View onLayout={e => setHeaderHeight(e.nativeEvent.layout.height)}>
            {/* Backdrop */}
            <View style={{ height: backdropHeight }}>
              {coverUri ? (
                <RemoteImage
                  uri={coverUri}
                  sourceId={params.sourceId}
                  blurRadius={28}
                  style={StyleSheet.absoluteFill}
                  resizeMode="cover"
                />
              ) : null}
              <LinearGradient
                colors={[withAlpha(tint, 0.2), 'transparent', theme.colors.bg]}
                locations={[0, 0.45, 1]}
                style={StyleSheet.absoluteFill}
              />

              <Pressable
                onPress={() => navigation.goBack()}
                style={[styles.backBtn, { top: insets.top + 6, backgroundColor: theme.colors.scrim }]}
              >
                <Icon name="back" size={22} color={theme.colors.text} />
              </Pressable>
            </View>

            {/* Header block */}
            <View style={[styles.headerRow, { marginTop: -backdropHeight * 0.42 }]}>
              <Pressable
                onPress={() => setCoverSheet(true)}
                disabled={coverBusy}
                accessibilityRole="button"
                accessibilityLabel="Change cover art"
                accessibilityHint="Pick a local image or reset the cover"
                style={({ pressed }) => [styles.coverPress, { opacity: pressed ? 0.8 : 1 }]}
              >
                {coverUri ? (
                  <RemoteImage
                    uri={coverUri}
                    sourceId={params.sourceId}
                    style={[styles.cover, { borderColor: theme.colors.border }]}
                    fallback={<Skeleton width={108} height={158} radius={12} />}
                  />
                ) : (
                  <Skeleton width={108} height={158} radius={12} />
                )}
                <View
                  style={[
                    styles.coverEditBadge,
                    { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                  ]}
                >
                  {coverBusy ? (
                    <ActivityIndicator size="small" color={theme.colors.text} />
                  ) : (
                    <Icon name="edit" size={13} color={theme.colors.text} />
                  )}
                </View>
              </Pressable>
              <View style={styles.headerMeta}>
                <Pressable
                  onPress={() => {
                    if (!manga?.title) return;
                    Clipboard.setString(manga.title);
                    notify('Title copied to clipboard');
                  }}
                  disabled={!manga?.title}
                  accessibilityRole="button"
                  accessibilityHint="Copies the title to the clipboard"
                  style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
                >
                  <Text numberOfLines={3} style={[theme.typography.title, { color: theme.colors.text }]}>
                    {manga?.title ?? 'Loading\u2026'}
                  </Text>
                </Pressable>
                {manga?.author ? (
                  <Text style={{ color: theme.colors.textMuted, marginTop: 4 }}>{manga.author}</Text>
                ) : null}
                {manga?.status ? (
                  <View style={[styles.statusPill, { borderColor: theme.colors.border }]}>
                    <View style={[styles.dot, { backgroundColor: theme.colors.accent }]} />
                    <Text style={{ color: theme.colors.textMuted, fontSize: 12, fontWeight: '600' }}>
                      {cap(manga.status)}
                    </Text>
                  </View>
                ) : null}
              </View>
            </View>

            {/* Genres */}
            {manga?.genres?.length ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.genres}
              >
                {manga.genres.map(g => (
                  <View key={g} style={[styles.genreChip, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
                    <Text style={{ color: theme.colors.textMuted, fontSize: 12.5 }}>{g}</Text>
                  </View>
                ))}
              </ScrollView>
            ) : null}

            {/* Actions */}
            <View style={styles.actions}>
              <Pressable
                onPress={() => resume && openReader(resume.chapter, resume.page)}
                style={({ pressed }) => [styles.primaryBtn, { backgroundColor: theme.colors.accent, opacity: pressed ? 0.9 : 1 }]}
              >
                <Icon name="book" size={18} color={theme.colors.onAccent} />
                <Text style={{ color: theme.colors.onAccent, fontWeight: '700', fontSize: 15 }}>
                  {resume?.resuming ? 'Resume' : 'Start reading'}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  if (!manga) return;
                  if (favorited) {
                    removeFromLibrary();
                  } else {
                    addToLibrary();
                  }
                }}
                onLongPress={() => favorited && setCatSheet(true)}
                style={[
                  styles.secondaryBtn,
                  {
                    borderColor: favorited ? theme.colors.accent : theme.colors.border,
                    backgroundColor: favorited ? withAlpha(theme.colors.accent, 0.14) : 'transparent',
                  },
                ]}
              >
                <Icon
                  name="bookmark"
                  size={18}
                  color={favorited ? theme.colors.accent : theme.colors.text}
                  filled={favorited}
                />
              </Pressable>
            </View>

            {favorited ? (
              <Pressable onPress={() => setCatSheet(true)} style={styles.catRow}>
                <Icon name="bookmark" size={14} color={theme.colors.textMuted} />
                <Text style={{ color: theme.colors.textMuted, fontSize: 13, flex: 1 }} numberOfLines={1}>
                  {assignedNames.length > 0 ? assignedNames.join(', ') : 'Add to category'}
                </Text>
                <Icon name="chevronRight" size={15} color={theme.colors.textFaint} />
              </Pressable>
            ) : null}

            {/* Source attribution + actions (open in browser / migrate) */}
            <Pressable onPress={() => setSourceSheet(true)} style={styles.catRow}>
              <Icon name="globe" size={14} color={theme.colors.textMuted} />
              <Text style={{ color: theme.colors.textMuted, fontSize: 13, flex: 1 }} numberOfLines={1}>
                {sourceName ? `Source: ${sourceName}` : 'Source options'}
              </Text>
              <Icon name="chevronRight" size={15} color={theme.colors.textFaint} />
            </Pressable>

            {/* Description */}
            {manga?.description ? (
              <Pressable onPress={() => setExpanded(e => !e)} style={styles.descWrap}>
                <Markdown
                  text={manga.description}
                  numberOfLines={expanded ? undefined : 3}
                  style={{ color: theme.colors.textMuted }}
                />
                <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={16} color={theme.colors.textFaint} />
              </Pressable>
            ) : null}

            <SimilarTitles
              manga={manga}
              enabled={!!liveChapters}
              onOpen={m =>
                navigation.push('MangaDetail', { sourceId: m.sourceId, mangaUrl: m.url, preview: m })
              }
            />

            {offlineOnly ? (
              <View
                style={[
                  styles.offlineNote,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                ]}
              >
                <Icon name="download" size={18} color={theme.colors.accent} />
                <Text style={[styles.offlineText, { color: theme.colors.textMuted }]}>
                  {sourceMissing
                    ? `Showing your ${downloadedHere.length} downloaded chapters. The extension for this title isn't installed.`
                    : `Showing your ${downloadedHere.length} downloaded chapters. The source couldn't be reached.`}
                </Text>
                {sourceMissing ? null : (
                  <Pressable onPress={reloadChapters} hitSlop={8}>
                    <Text style={{ color: theme.colors.accent, fontWeight: '700', fontSize: 13 }}>Retry</Text>
                  </Pressable>
                )}
              </View>
            ) : null}

            {/* Chapters */}
            <View style={styles.chaptersHeader}>
              <Text style={[theme.typography.heading, { color: theme.colors.text }]}>
                Chapters
                {listedChapters ? ` (${displayedChapters.length})` : ''}
              </Text>
              <View style={styles.chapterHeaderActions}>
                {downloadedHere.length > 0 && !offlineOnly ? (
                  <Pressable
                    onPress={() => setDownloadedOnly(on => !on)}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityState={{ selected: filterDownloaded }}
                    accessibilityLabel={
                      filterDownloaded ? 'Show all chapters' : 'Show only downloaded chapters'
                    }
                    style={[
                      styles.downloadedChip,
                      filterDownloaded
                        ? { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent }
                        : { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                    ]}
                  >
                    <Icon
                      name="check"
                      size={12}
                      color={filterDownloaded ? theme.colors.onAccent : theme.colors.textMuted}
                      strokeWidth={2.6}
                    />
                    <Text
                      style={[
                        styles.downloadedChipText,
                        { color: filterDownloaded ? theme.colors.onAccent : theme.colors.textMuted },
                      ]}
                    >
                      {`${downloadedHere.length} downloaded`}
                    </Text>
                  </Pressable>
                ) : null}
                <Pressable
                  onPress={() => setBulkSheet(true)}
                  hitSlop={8}
                  disabled={chapters.length === 0}
                  style={styles.sortBtn}
                >
                  <Icon name="download" size={17} color={theme.colors.textMuted} />
                </Pressable>
                <Pressable
                  onPress={() => setOldestFirst(params.sourceId, params.mangaUrl, !sortAsc)}
                  hitSlop={8}
                  disabled={chapters.length === 0}
                  style={styles.sortBtn}
                >
                  <Text style={{ color: theme.colors.textMuted, fontSize: 12.5, fontWeight: '700' }}>
                    {sortAsc ? 'Oldest first' : 'Newest first'}
                  </Text>
                  <Icon name="filter" size={16} color={theme.colors.textMuted} />
                </Pressable>
              </View>
            </View>
            {groups.length > 1 ? (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.groupRow}
              >
                {groups.map(group => {
                  const shown = !hiddenGroups.includes(group.name);
                  const label = group.name || 'No group';
                  return (
                    <Pressable
                      key={group.name}
                      onPress={() => toggleGroup(group.name)}
                      hitSlop={4}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: shown }}
                      accessibilityLabel={`${label}, ${group.count} chapters`}
                      accessibilityHint={shown ? 'Hides this group' : 'Shows this group'}
                      style={[
                        styles.downloadedChip,
                        shown
                          ? { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }
                          : { borderColor: theme.colors.border },
                      ]}
                    >
                      {shown ? (
                        <Icon name="check" size={12} color={theme.colors.text} strokeWidth={2.6} />
                      ) : null}
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.downloadedChipText,
                          { color: shown ? theme.colors.text : theme.colors.textMuted },
                          !shown && styles.groupHiddenText,
                        ]}
                      >
                        {`${label} \u00B7 ${group.count}`}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          !listedChapters && chaptersLoading ? (
            <>
              {Array.from({ length: 6 }).map((_, i) => (
                <View key={i} style={{ paddingHorizontal: theme.spacing.lg, paddingVertical: 12 }}>
                  <Skeleton width="60%" height={14} />
                </View>
              ))}
            </>
          ) : (
            <ChaptersNotice
              sourceMissing={sourceMissing}
              error={chaptersError}
              canBrowse={!sourceMissing}
              canMigrate={otherSourceCount > 0}
              onRetry={onRefresh}
              onBrowse={() => setSourceSheet(true)}
              onMigrate={() => setMigratePick(true)}
            />
          )
        }
      />

      <FastScroller
        ref={fastScrollerRef}
        scrollTo={scrollListTo}
        contentHeight={contentHeight}
        viewportHeight={viewportHeight}
        topInset={insets.top + 56}
        bottomInset={insets.bottom + 24}
      />

      {selecting ? (
        <SelectionBar
          count={selected.size}
          total={displayedChapters.length}
          onSelectAll={selectAll}
          onClear={clearSelection}
          onMarkRead={() => markSelected(true)}
          onMarkUnread={() => markSelected(false)}
          onDownload={downloadSelected}
          onDeleteDownloads={
            displayedChapters.some(c => selected.has(c.url) && downloadedUrls.has(c.url))
              ? deleteSelectedDownloads
              : undefined
          }
        />
      ) : null}

      <BulkDownloadSheet
        visible={bulkSheet}
        totalCount={groupChapters?.length ?? 0}
        unreadCount={unreadChapters.length}
        onAll={() => {
          setBulkSheet(false);
          queueDownloads(downloadOrder(groupChapters ?? []), 'chapters');
        }}
        onUnread={() => {
          setBulkSheet(false);
          queueDownloads(downloadOrder(unreadChapters), 'unread chapters');
        }}
        onClose={() => setBulkSheet(false)}
      />

      <CategoryAssignSheet
        visible={catSheet}
        selectedIds={favorite?.categoryIds ?? []}
        onToggle={onToggleCategory}
        onManage={() => {
          setCatSheet(false);
          navigation.navigate('Categories');
        }}
        onClose={() => setCatSheet(false)}
      />

      <SourceActionsSheet
        visible={sourceSheet}
        sourceName={sourceName}
        onOpenBrowser={onOpenInBrowser}
        onMigrate={() => {
          setSourceSheet(false);
          setMigratePick(true);
        }}
        onClose={() => setSourceSheet(false)}
      />

      <CoverOptionsSheet
        visible={coverSheet}
        hasCustomCover={!!customCover}
        onPick={onPickCover}
        onReset={onResetCover}
        onClose={() => setCoverSheet(false)}
      />

      <SourcePickerSheet
        visible={migratePick}
        sources={(sources ?? []).filter(s => s.id !== params.sourceId)}
        selectedId={params.sourceId}
        onSelect={onMigrateTo}
        onClose={() => setMigratePick(false)}
      />

      <MigrateConfirmSheet
        target={migrateTarget}
        fromSourceName={sourceName}
        onReplace={() => confirmMigrate(true)}
        onKeepBoth={() => confirmMigrate(false)}
        onClose={() => setMigrateTarget(null)}
      />

      <DuplicateAddSheet
        title={manga?.title}
        candidates={dupPrompt}
        sourceNameById={id => sources?.find(s => s.id === id)?.name}
        onMigrate={onDupMigrate}
        onAddBoth={onDupAddBoth}
        onClose={() => setDupPrompt(null)}
      />

      <MigrateResultPickSheet
        data={migrateResults}
        onPick={onPickMigrateResult}
        onClose={() => setMigrateResults(null)}
      />

      {migrating ? (
        <View style={styles.migrateOverlay}>
          <ActivityIndicator color="#fff" />
          <Text style={styles.migrateText}>{'Searching\u2026'}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** Bottom sheet of actions for the source a manga belongs to. */
/**
 * Bottom action bar shown while chapters are selected. Mirrors the long-press
 * selection pattern used elsewhere in the app: the bar owns the bulk actions so
 * the rows themselves stay tap-to-toggle.
 */
function SelectionBar({
  count,
  total,
  onSelectAll,
  onClear,
  onMarkRead,
  onMarkUnread,
  onDownload,
  onDeleteDownloads,
}: {
  count: number;
  total: number;
  onSelectAll: () => void;
  onClear: () => void;
  onMarkRead: () => void;
  onMarkUnread: () => void;
  onDownload: () => void;
  /** Present when some selected chapters are downloaded. */
  onDeleteDownloads?: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const actions: { key: string; icon: IconName; label: string; onPress: () => void }[] = [
    { key: 'read', icon: 'check', label: 'Read', onPress: onMarkRead },
    { key: 'unread', icon: 'book', label: 'Unread', onPress: onMarkUnread },
    { key: 'download', icon: 'download', label: 'Download', onPress: onDownload },
  ];
  if (onDeleteDownloads) {
    actions.push({ key: 'delete', icon: 'trash', label: 'Delete', onPress: onDeleteDownloads });
  }
  return (
    <View
      style={[
        styles.selectionBar,
        {
          backgroundColor: theme.colors.surface,
          borderColor: theme.colors.border,
          paddingBottom: insets.bottom + 10,
        },
      ]}
    >
      <View style={styles.selectionHeader}>
        <Pressable onPress={onClear} hitSlop={10} style={styles.selectionClose}>
          <Icon name="close" size={18} color={theme.colors.text} />
        </Pressable>
        <Text style={[theme.typography.bodyStrong, { color: theme.colors.text, flex: 1 }]}>
          {count} selected
        </Text>
        <Pressable onPress={count === total ? onClear : onSelectAll} hitSlop={10}>
          <Text style={{ color: theme.colors.accent, fontSize: 12.5, fontWeight: '700' }}>
            {count === total ? 'Clear' : 'Select all'}
          </Text>
        </Pressable>
      </View>
      <View style={styles.selectionActions}>
        {actions.map(a => (
          <Pressable
            key={a.key}
            onPress={a.onPress}
            style={({ pressed }) => [
              styles.selectionAction,
              { backgroundColor: pressed ? theme.colors.bg : 'transparent' },
            ]}
          >
            <Icon name={a.icon} size={20} color={theme.colors.text} />
            <Text style={{ color: theme.colors.textMuted, fontSize: 11.5, fontWeight: '700' }}>
              {a.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

/** Bulk download picker: the whole manga, or only what hasn't been read. */
function BulkDownloadSheet({
  visible,
  totalCount,
  unreadCount,
  onAll,
  onUnread,
  onClose,
}: {
  visible: boolean;
  totalCount: number;
  unreadCount: number;
  onAll: () => void;
  onUnread: () => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const items = [
    {
      key: 'unread',
      icon: 'book' as IconName,
      label: 'Unread chapters',
      hint: `${unreadCount} chapter${unreadCount === 1 ? '' : 's'} not marked read`,
      onPress: onUnread,
    },
    {
      key: 'all',
      icon: 'download' as IconName,
      label: 'Whole manga',
      hint: `All ${totalCount} chapter${totalCount === 1 ? '' : 's'}`,
      onPress: onAll,
    },
  ];
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      style={[
        styles.sheet,
        { backgroundColor: theme.colors.bg, paddingBottom: insets.bottom + 10, borderColor: theme.colors.border },
      ]}
    >
      <View style={styles.grabber} />
      <Text style={[theme.typography.heading, { color: theme.colors.text, marginBottom: 2 }]}>
        Download chapters
      </Text>
      <Text style={{ color: theme.colors.textMuted, fontSize: 12.5, marginBottom: 8 }}>
        Chapters already downloaded or queued are skipped. Downloads run one at a time
        in the background.
      </Text>
      {items.map(item => (
        <Pressable
          key={item.key}
          onPress={item.onPress}
          style={({ pressed }) => [
            styles.actionRow,
            { backgroundColor: pressed ? theme.colors.surface : 'transparent' },
          ]}
        >
          <Icon name={item.icon} size={20} color={theme.colors.text} />
          <View style={{ flex: 1 }}>
            <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
              {item.label}
            </Text>
            <Text style={{ color: theme.colors.textMuted, fontSize: 12.5, marginTop: 2 }}>
              {item.hint}
            </Text>
          </View>
        </Pressable>
      ))}
    </BottomSheet>
  );
}

function SourceActionsSheet({
  visible,
  sourceName,
  onOpenBrowser,
  onMigrate,
  onClose,
}: {
  visible: boolean;
  sourceName?: string;
  onOpenBrowser: () => void;
  onMigrate: () => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const items: { key: string; icon: 'globe' | 'arrowRight'; label: string; hint: string; onPress: () => void }[] = [
    {
      key: 'browser',
      icon: 'globe',
      label: 'Open in browser',
      hint: 'View the page or clear a Cloudflare check',
      onPress: onOpenBrowser,
    },
    {
      key: 'migrate',
      icon: 'arrowRight',
      label: 'Migrate to another source',
      hint: 'Find this title on a different source',
      onPress: onMigrate,
    },
  ];
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      style={[
        styles.sheet,
        { backgroundColor: theme.colors.bg, paddingBottom: insets.bottom + 10, borderColor: theme.colors.border },
      ]}
    >
      <View style={styles.grabber} />
      <Text style={[theme.typography.heading, { color: theme.colors.text, marginBottom: 2 }]}>
        {sourceName ?? 'Source'}
      </Text>
      <Text style={{ color: theme.colors.textMuted, fontSize: 12.5, marginBottom: 8 }}>
        If a source stops loading, open it in the browser to clear a block, or migrate the title.
      </Text>
      {items.map(item => (
        <Pressable
          key={item.key}
          onPress={item.onPress}
          style={({ pressed }) => [
            styles.actionRow,
            { backgroundColor: pressed ? theme.colors.surface : 'transparent' },
          ]}
        >
          <Icon name={item.icon} size={20} color={theme.colors.text} />
          <View style={{ flex: 1 }}>
            <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
              {item.label}
            </Text>
            <Text style={{ color: theme.colors.textMuted, fontSize: 12.5, marginTop: 2 }}>
              {item.hint}
            </Text>
          </View>
        </Pressable>
      ))}
    </BottomSheet>
  );
}

function CoverOptionsSheet({
  visible,
  hasCustomCover,
  onPick,
  onReset,
  onClose,
}: {
  visible: boolean;
  hasCustomCover: boolean;
  onPick: () => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const items: { key: string; icon: IconName; label: string; hint: string; onPress: () => void }[] = [
    {
      key: 'pick',
      icon: 'image',
      label: 'Choose from device',
      hint: 'Use a local image as this title’s cover',
      onPress: onPick,
    },
  ];
  if (hasCustomCover) {
    items.push({
      key: 'reset',
      icon: 'refresh',
      label: 'Reset to default',
      hint: 'Go back to the source’s cover',
      onPress: onReset,
    });
  }
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      style={[
        styles.sheet,
        { backgroundColor: theme.colors.bg, paddingBottom: insets.bottom + 10, borderColor: theme.colors.border },
      ]}
    >
      <View style={styles.grabber} />
      <Text style={[theme.typography.heading, styles.sheetTitle, { color: theme.colors.text }]}>
        Cover art
      </Text>
      <Text style={[styles.sheetSub, { color: theme.colors.textMuted }]}>
        Pick a local image, or use a reader page as the cover from its page options menu.
      </Text>
      {items.map(item => (
        <Pressable
          key={item.key}
          onPress={item.onPress}
          style={({ pressed }) => [
            styles.actionRow,
            { backgroundColor: pressed ? theme.colors.surface : 'transparent' },
          ]}
        >
          <Icon name={item.icon} size={20} color={theme.colors.text} />
          <View style={styles.sheetRowText}>
            <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
              {item.label}
            </Text>
            <Text style={[styles.sheetRowHint, { color: theme.colors.textMuted }]}>
              {item.hint}
            </Text>
          </View>
        </Pressable>
      ))}
    </BottomSheet>
  );
}

/**
 * Confirms a migration once a match is found. Lets the user replace the original
 * (move + remove) or keep both, and explains that progress/categories/history
 * are copied. Surfaced only when there's local state worth carrying over.
 */
function MigrateConfirmSheet({
  target,
  fromSourceName,
  onReplace,
  onKeepBoth,
  onClose,
}: {
  target: { to: MangaDto; toSourceName?: string; plan: MigrationPlan } | null;
  fromSourceName?: string;
  onReplace: () => void;
  onKeepBoth: () => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const toName = target?.toSourceName ?? 'the new source';
  const fromName = fromSourceName ?? 'the current source';
  const duplicate = target?.plan.targetDuplicate ?? false;
  return (
    <BottomSheet
      visible={target != null}
      onClose={onClose}
      style={[
        styles.sheet,
        { backgroundColor: theme.colors.bg, paddingBottom: insets.bottom + 12, borderColor: theme.colors.border },
      ]}
    >
      <View style={styles.grabber} />
      <Text style={[theme.typography.heading, { color: theme.colors.text, marginBottom: 2 }]}>
        Migrate to {toName}?
      </Text>
      <Text style={{ color: theme.colors.textMuted, fontSize: 12.5, marginBottom: 14, lineHeight: 18 }}>
        {duplicate
          ? `"${target?.to.title}" is already in your library on ${toName}. Your reading progress, history and categories from ${fromName} will be copied onto it.`
          : `Your reading progress, history and categories will be copied to ${toName}.`}
      </Text>

      <Pressable
        onPress={onReplace}
        style={({ pressed }) => [
          styles.migrateChoice,
          { backgroundColor: theme.colors.accent, opacity: pressed ? 0.9 : 1 },
        ]}
      >
        <Icon name="arrowRight" size={18} color={theme.colors.onAccent} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: theme.colors.onAccent, fontWeight: '700', fontSize: 14 }}>Replace</Text>
          <Text style={{ color: theme.colors.onAccent, opacity: 0.8, fontSize: 11.5, marginTop: 1 }}>
            Move here and remove the original from {fromName}
          </Text>
        </View>
      </Pressable>

      <Pressable
        onPress={onKeepBoth}
        style={({ pressed }) => [
          styles.migrateChoice,
          { borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border, opacity: pressed ? 0.7 : 1 },
        ]}
      >
        <Icon name="bookmark" size={18} color={theme.colors.text} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: theme.colors.text, fontWeight: '700', fontSize: 14 }}>Keep both</Text>
          <Text style={{ color: theme.colors.textMuted, fontSize: 11.5, marginTop: 1 }}>
            Copy progress, keep the original too
          </Text>
        </View>
      </Pressable>

      <Pressable onPress={onClose} hitSlop={8} style={styles.migrateCancel}>
        <Text style={{ color: theme.colors.textMuted, fontSize: 13.5, fontWeight: '600' }}>Cancel</Text>
      </Pressable>
    </BottomSheet>
  );
}

/**
 * Shown when the user adds a title they already follow on another source. Lists
 * every matching library copy so the user picks which one to migrate their
 * reading state *from* (its old copy is removed) — instead of the app guessing —
 * or keeps both copies.
 */
function DuplicateAddSheet({
  title,
  candidates,
  sourceNameById,
  onMigrate,
  onAddBoth,
  onClose,
}: {
  title?: string;
  candidates: FavoriteManga[] | null;
  sourceNameById: (sourceId: string) => string | undefined;
  onMigrate: (existing: FavoriteManga) => void;
  onAddBoth: () => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const customCovers = useMangaCovers();
  const list = candidates ?? [];
  const visible = list.length > 0;
  const multiple = list.length > 1;
  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      scrollable
      style={[
        styles.sheet,
        { backgroundColor: theme.colors.bg, paddingBottom: insets.bottom + 12, borderColor: theme.colors.border },
      ]}
    >
      <View style={styles.grabber} />
      <Text style={[theme.typography.heading, { color: theme.colors.text, marginBottom: 2 }]}>
        Already in your library
      </Text>
      <Text style={{ color: theme.colors.textMuted, fontSize: 12.5, marginBottom: 12, lineHeight: 18 }}>
        {multiple
          ? `"${title ?? 'This title'}" matches more than one title in your library. Pick the copy to migrate your progress, history and categories from onto this source — or keep them all.`
          : `"${title ?? 'This title'}" is already in your library. Migrate your progress, history and categories onto this source, or keep both copies.`}
      </Text>

      <Text style={{ color: theme.colors.textFaint, fontSize: 11, fontWeight: '700', letterSpacing: 1, marginBottom: 6 }}>
        MIGRATE FROM
      </Text>
      <ScrollView style={styles.pickList} keyboardShouldPersistTaps="handled">
        {list.map(c => {
          const coverUri = customCovers[mangaCoverKey(c.sourceId, c.url)] ?? c.thumbnailUrl;
          const tint = seededColor(coverUri ?? c.title, 0.5, 0.3);
          return (
            <Pressable
              key={`${c.sourceId}\u0000${c.url}`}
              onPress={() => onMigrate(c)}
              style={({ pressed }) => [styles.pickRow, { backgroundColor: pressed ? theme.colors.surface : 'transparent' }]}
            >
              <View style={[styles.pickThumb, { backgroundColor: tint }]}>
                {coverUri ? (
                  <RemoteImage uri={coverUri} sourceId={c.sourceId} style={StyleSheet.absoluteFill} resizeMode="cover" />
                ) : null}
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]} numberOfLines={1}>
                  {c.title}
                </Text>
                <Text style={{ color: theme.colors.textMuted, fontSize: 12, marginTop: 2 }} numberOfLines={1}>
                  {sourceNameById(c.sourceId) ?? 'Unknown source'}
                </Text>
              </View>
              <Icon name="arrowRight" size={18} color={theme.colors.accent} />
            </Pressable>
          );
        })}
      </ScrollView>

      <Pressable
        onPress={onAddBoth}
        style={({ pressed }) => [
          styles.migrateChoice,
          { borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border, opacity: pressed ? 0.7 : 1, marginTop: 12 },
        ]}
      >
        <Icon name="bookmark" size={18} color={theme.colors.text} />
        <View style={{ flex: 1 }}>
          <Text style={{ color: theme.colors.text, fontWeight: '700', fontSize: 14 }}>Add anyway</Text>
          <Text style={{ color: theme.colors.textMuted, fontSize: 11.5, marginTop: 1 }}>
            {multiple ? 'Keep this copy and all the existing ones' : 'Keep both copies in your library'}
          </Text>
        </View>
      </Pressable>

      <Pressable onPress={onClose} hitSlop={8} style={styles.migrateCancel}>
        <Text style={{ color: theme.colors.textMuted, fontSize: 13.5, fontWeight: '600' }}>Cancel</Text>
      </Pressable>
    </BottomSheet>
  );
}

/**
 * Step between "migrate to another source" and the confirm sheet: shows the
 * search results from the chosen source so the user picks the right match rather
 * than the app taking the first hit (often a sequel, spin-off or wrong language).
 */
function MigrateResultPickSheet({
  data,
  onPick,
  onClose,
}: {
  data: { sourceId: string; sourceName?: string; query: string; results: MangaDto[] } | null;
  onPick: (match: MangaDto) => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const customCovers = useMangaCovers();
  const results = data?.results ?? [];
  return (
    <BottomSheet
      visible={data != null}
      onClose={onClose}
      scrollable
      style={[
        styles.sheet,
        { backgroundColor: theme.colors.bg, paddingBottom: insets.bottom + 12, borderColor: theme.colors.border },
      ]}
    >
      <View style={styles.grabber} />
      <Text style={[theme.typography.heading, { color: theme.colors.text, marginBottom: 2 }]}>
        Pick the match
      </Text>
      <Text style={{ color: theme.colors.textMuted, fontSize: 12.5, marginBottom: 12, lineHeight: 18 }}>
        {`Results on ${data?.sourceName ?? 'the source'} for "${data?.query ?? ''}". Choose the title to migrate your reading state onto.`}
      </Text>

      <ScrollView style={styles.pickList} keyboardShouldPersistTaps="handled">
        {results.map(m => {
          const coverUri = customCovers[mangaCoverKey(m.sourceId, m.url)] ?? m.thumbnailUrl;
          const tint = seededColor(coverUri ?? m.title, 0.5, 0.3);
          return (
            <Pressable
              key={m.url}
              onPress={() => onPick(m)}
              style={({ pressed }) => [styles.pickRow, { backgroundColor: pressed ? theme.colors.surface : 'transparent' }]}
            >
              <View style={[styles.pickThumb, { backgroundColor: tint }]}>
                {coverUri ? (
                  <RemoteImage uri={coverUri} sourceId={m.sourceId} style={StyleSheet.absoluteFill} resizeMode="cover" />
                ) : null}
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]} numberOfLines={2}>
                  {m.title}
                </Text>
                {m.author ? (
                  <Text style={{ color: theme.colors.textMuted, fontSize: 12, marginTop: 2 }} numberOfLines={1}>
                    {m.author}
                  </Text>
                ) : null}
              </View>
              <Icon name="arrowRight" size={18} color={theme.colors.accent} />
            </Pressable>
          );
        })}
      </ScrollView>

      <Pressable onPress={onClose} hitSlop={8} style={[styles.migrateCancel, { marginTop: 10 }]}>
        <Text style={{ color: theme.colors.textMuted, fontSize: 13.5, fontWeight: '600' }}>Cancel</Text>
      </Pressable>
    </BottomSheet>
  );
}

function cap(s: string): string {
  return s.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

/**
 * Shown in place of the chapter list when it's empty — most often because the
 * title's extension isn't installed (common after a Mihon import) or the source
 * is blocked/down. Explains why and offers the recovery paths the app already
 * has: retry, open in the browser (to clear a Cloudflare check), or migrate.
 */
function ChaptersNotice({
  sourceMissing,
  error,
  canBrowse,
  canMigrate,
  onRetry,
  onBrowse,
  onMigrate,
}: {
  sourceMissing: boolean;
  error: Error | null;
  canBrowse: boolean;
  canMigrate: boolean;
  onRetry: () => void;
  onBrowse: () => void;
  onMigrate: () => void;
}) {
  const theme = useTheme();
  const humanCheck = needsHumanCheck(error);
  const title = sourceMissing
    ? 'Source not installed'
    : humanCheck
      ? 'Cloudflare wants a quick check'
      : error
        ? "Couldn't load chapters"
        : 'No chapters found';
  const message = sourceMissing
    ? "The extension this title came from isn't installed, so its chapters can't load. Install that extension, or migrate the title to a source you already have."
    : humanCheck
      ? 'The source is asking visitors to prove they are human, which only you can do. Open it in the browser, pass the check, then retry — the app keeps the result.'
      : error
        ? 'The source blocked or failed the request. If it shows a Cloudflare check, open it in the browser to clear it, then retry — or migrate to another source.'
        : 'This source returned no chapters. Try again, open it in the browser, or migrate the title to another source.';

  // The action that can actually fix the problem goes first.
  const retryButton = { key: 'retry', label: 'Retry', icon: 'refresh' as const, onPress: onRetry, show: true };
  const browseButton = { key: 'browse', label: 'Open in browser', icon: 'globe' as const, onPress: onBrowse, show: canBrowse };
  const buttons: { key: string; label: string; icon: 'refresh' | 'globe' | 'arrowRight'; onPress: () => void; show: boolean }[] = [
    ...(humanCheck ? [browseButton, retryButton] : [retryButton, browseButton]),
    { key: 'migrate', label: 'Migrate', icon: 'arrowRight', onPress: onMigrate, show: canMigrate },
  ];

  return (
    <View style={styles.notice}>
      <Icon name={sourceMissing ? 'globe' : 'refresh'} size={22} color={theme.colors.textMuted} />
      <Text style={[theme.typography.bodyStrong, { color: theme.colors.text, marginTop: 8 }]}>
        {title}
      </Text>
      <Text
        style={{
          color: theme.colors.textMuted,
          fontSize: 12.5,
          lineHeight: 18,
          textAlign: 'center',
          marginTop: 4,
        }}
      >
        {message}
      </Text>
      <View style={styles.noticeBtnRow}>
        {buttons
          .filter(b => b.show)
          .map(b => (
            <Pressable
              key={b.key}
              onPress={b.onPress}
              style={({ pressed }) => [
                styles.noticeBtn,
                { borderColor: theme.colors.border, backgroundColor: pressed ? theme.colors.surface : 'transparent' },
              ]}
            >
              <Icon name={b.icon} size={15} color={theme.colors.text} />
              <Text style={{ color: theme.colors.text, fontSize: 12.5, fontWeight: '700' }}>
                {b.label}
              </Text>
            </Pressable>
          ))}
      </View>
    </View>
  );
}

/** Per-chapter download control: download / progress / done / retry. */
const chapterRowKey = (ch: ChapterDto, i: number) => `${ch.url}:${i}`;

const ChapterRow = React.memo(function ChapterRow({
  chapter: ch,
  progress: prog,
  picked,
  selecting,
  manga,
  dropped,
  onPress,
  onLongPress,
  onLayout,
}: {
  onLayout?: (e: LayoutChangeEvent) => void;
  chapter: ChapterDto;
  progress: ChapterProgress | undefined;
  picked: boolean;
  selecting: boolean;
  manga: MangaDto | undefined;
  /** Downloaded, but the source doesn't list it any more. */
  dropped: boolean;
  onPress: (ch: ChapterDto) => void;
  onLongPress: (ch: ChapterDto) => void;
}) {
  const theme = useTheme();
  const inProgress = !!prog && !prog.read && prog.lastPage > 0;
  const scanlator = cleanScanlator(ch.scanlator);
  return (
    <Pressable
      onLayout={onLayout}
      onPress={() => onPress(ch)}
      onLongPress={() => onLongPress(ch)}
      delayLongPress={250}
      style={({ pressed }) => [
        styles.chapterRow,
        {
          borderColor: theme.colors.border,
          backgroundColor: picked
            ? withAlpha(theme.colors.accent, 0.16)
            : pressed
            ? theme.colors.surface
            : 'transparent',
        },
      ]}
    >
      {selecting ? (
        <View
          style={[
            styles.selectDot,
            picked
              ? { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent }
              : { borderColor: theme.colors.textFaint },
          ]}
        >
          {picked ? <Icon name="check" size={14} color={theme.colors.onAccent} strokeWidth={3} /> : null}
        </View>
      ) : null}
      <View style={[styles.chapterText, { opacity: prog?.read ? 0.45 : 1 }]}>
        <Text
          numberOfLines={1}
          style={[
            theme.typography.bodyStrong,
            { color: prog?.read ? theme.colors.textFaint : theme.colors.text },
          ]}
        >
          {ch.name}
        </Text>
        {/* One line so every row is the same height; the list's offset
            estimates (and the fast-scroll thumb) rely on that. */}
        <View style={styles.chapterMeta}>
          <Text numberOfLines={1} style={[styles.chapterMetaText, { color: theme.colors.textFaint }]}>
            {formatDate(ch.dateUpload)}
            {scanlator ? `  \u00B7  ${scanlator}` : ''}
            {dropped ? '  \u00B7  No longer on source' : ''}
          </Text>
          {inProgress && prog ? (
            <Text style={[styles.chapterProgress, { color: theme.colors.accent }]}>
              {formatProgress(prog)}
            </Text>
          ) : null}
        </View>
      </View>
      {selecting ? null : <ChapterDownloadButton manga={manga} chapter={ch} />}
    </Pressable>
  );
});

function ChapterDownloadButton({
  manga,
  chapter,
}: {
  manga: MangaDto | undefined;
  chapter: ChapterDto;
}) {
  const theme = useTheme();
  const entry = useDownloadEntry(chapter.sourceId, chapter.url);
  const status = entry?.status;

  const onPress = () => {
    if (!status) {
      if (manga) {
        enqueueDownload(manga, chapter);
        offerToAddToLibrary(manga);
      }
      return;
    }
    if (status === 'error') {
      retryDownload(chapter.sourceId, chapter.url);
      return;
    }
    if (status === 'done') {
      Alert.alert('Remove download', `Delete the downloaded "${chapter.name}"?`, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => removeDownload(chapter.sourceId, chapter.url),
        },
      ]);
      return;
    }
    // queued or downloading -> cancel
    removeDownload(chapter.sourceId, chapter.url);
  };

  let content: React.ReactNode;
  if (status === 'done') {
    content = (
      <View style={[styles.dlDone, { backgroundColor: theme.colors.accent }]}>
        <Icon name="check" size={14} color={theme.colors.onAccent} strokeWidth={3} />
      </View>
    );
  } else if (status === 'downloading') {
    const pct =
      entry && entry.pageCount > 0 ? Math.round((entry.downloaded / entry.pageCount) * 100) : null;
    content =
      pct != null ? (
        <Text style={{ color: theme.colors.accent, fontSize: 11, fontWeight: '800' }}>{pct}%</Text>
      ) : (
        <ActivityIndicator size="small" color={theme.colors.accent} />
      );
  } else if (status === 'queued') {
    content = <ActivityIndicator size="small" color={theme.colors.textMuted} />;
  } else if (status === 'error') {
    content = <Icon name="refresh" size={17} color="#E5604D" />;
  } else {
    content = <Icon name="download" size={18} color={theme.colors.textMuted} />;
  }

  return (
    <Pressable hitSlop={10} onPress={onPress} style={styles.dlBtn}>
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  offlineNote: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 16,
    marginTop: 16,
    padding: 12,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  offlineText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  downloadedChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 26,
    paddingHorizontal: 9,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  downloadedChipText: {
    fontSize: 12,
    fontWeight: '700',
  },
  groupRow: {
    gap: 8,
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  groupHiddenText: {
    textDecorationLine: 'line-through',
  },
  backBtn: {
    position: 'absolute',
    left: 14,
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerRow: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    gap: 14,
  },
  coverPress: {
    width: 108,
    height: 158,
  },
  cover: {
    width: 108,
    height: 158,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  coverEditBadge: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetTitle: {
    marginBottom: 2,
  },
  sheetSub: {
    fontSize: 12.5,
    marginBottom: 8,
  },
  sheetRowText: {
    flex: 1,
  },
  sheetRowHint: {
    fontSize: 12.5,
    marginTop: 2,
  },
  headerMeta: {
    flex: 1,
    justifyContent: 'flex-end',
    paddingBottom: 4,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start',
    marginTop: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  dot: { width: 6, height: 6, borderRadius: 3 },
  genres: {
    paddingHorizontal: 16,
    gap: 8,
    paddingTop: 16,
  },
  genreChip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 18,
  },
  primaryBtn: {
    flex: 1,
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
    justifyContent: 'center',
    height: 50,
    borderRadius: 14,
  },
  secondaryBtn: {
    width: 50,
    height: 50,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
  catRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 14,
    paddingVertical: 0,
  },
  descWrap: {
    paddingHorizontal: 16,
    paddingTop: 18,
    gap: 6,
  },
  chaptersHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 26,
    paddingBottom: 10,
  },
  sortBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  chapterHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  selectDot: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectionBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
  },
  selectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingBottom: 8,
  },
  selectionClose: {
    padding: 2,
  },
  selectionActions: {
    flexDirection: 'row',
    justifyContent: 'space-around',
  },
  selectionAction: {
    flex: 1,
    alignItems: 'center',
    gap: 4,
    paddingVertical: 10,
    borderRadius: 12,
  },
  chapterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 13,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  chapterText: {
    flex: 1,
  },
  chapterMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 2,
  },
  chapterMetaText: {
    fontSize: 12,
    flexShrink: 1,
  },
  chapterProgress: {
    fontSize: 12,
    fontWeight: '700',
  },
  notice: {
    alignItems: 'center',
    paddingHorizontal: 28,
    paddingVertical: 22,
  },
  noticeBtnRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    marginTop: 16,
  },
  noticeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  dlBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dlDone: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 18,
    paddingTop: 4,
  },
  grabber: {
    alignSelf: 'center',
    width: 38,
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(128,128,128,0.4)',
    marginTop: 8,
    marginBottom: 12,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 8,
    borderRadius: 10,
  },
  migrateChoice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 14,
    marginBottom: 10,
  },
  migrateCancel: {
    alignSelf: 'center',
    paddingVertical: 8,
    paddingHorizontal: 16,
    marginTop: 2,
  },
  migrateOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  migrateText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
  },
  pickList: {
    maxHeight: 340,
  },
  pickRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderRadius: 12,
  },
  pickThumb: {
    width: 44,
    height: 60,
    borderRadius: 8,
    overflow: 'hidden',
  },
});
