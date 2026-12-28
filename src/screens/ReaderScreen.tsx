import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  ScrollView,
  type ScrollViewProps,
  View,
  Text,
  Image,
  FlatList,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  useWindowDimensions,
  StatusBar,
  ToastAndroid,
  ViewToken,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import {
  Gesture,
  GestureDetector,
  type GestureUpdateEvent,
  type LongPressGestureHandlerEventPayload,
  type PanGestureHandlerEventPayload,
  type PinchGestureHandlerEventPayload,
  type TapGestureHandlerEventPayload,
  type GestureStateChangeEvent,
} from 'react-native-gesture-handler';
import { getEngine } from '../engine';
import { loadPages } from '../engine/pageCache';
import { recordProgress, recordRead } from '../library/history';
import { recordChapterProgress, setChaptersRead } from '../library/chapterProgress';
import {
  buildReaderItems,
  adjacentPageKey,
  indexOfPage,
  insertChapter,
  MAX_LOADED_CHAPTERS,
  neighboursOf,
  skipDuplicateChapters,
  toReadingOrder,
  type LoadedChapter,
  type ReaderItem,
} from '../reader/chapterWindow';
import {
  buildStripLayout,
  hasPageShape,
  pageShapeKey,
  PLACEHOLDER_RATIO,
  rememberPageShape,
} from '../reader/stripLayout';
import {
  getDownloadEntry,
  getDownloadedChapterUrl,
  useDownloadsHydrated,
  enqueueDownload,
  type DownloadStatus,
} from '../library/downloads';
import { offerToAddToLibrary } from '../library/downloadsLibrary';
import { mangaCoverKey, setMangaCover } from '../library/mangaCovers';
import { Icon, type IconName } from '../components/Icon';
import { PageSlider } from '../components/PageSlider';
import { BottomSheet } from '../components/BottomSheet';
import { useTheme } from '../theme/ThemeProvider';
import {
  READER_MODES,
  useReaderMode,
  setReaderMode,
  isHorizontal,
  isPaged,
  useReaderToggles,
  setReaderToggle,
  type ReaderMode,
} from '../reader/readerSettings';
import type { RootStackParamList } from '../navigation/types';
import type { ChapterDto, ImageFileDto, ImageTileDto, MangaDto, PageDto } from '../engine/types';

function notify(message: string): void {
  ToastAndroid.show(message, ToastAndroid.SHORT);
}

// Zoom tuning: a sane max pinch scale and a fixed double-tap step.
const MAX_SCALE = 4;
// Long enough that a thumb resting between scrolls doesn't open the page menu.
const HOLD_FOR_MENU_MS = 700;
const DOUBLE_TAP_SCALE = 2.5;
/** How long a double-tap or release eases into place. */
const ZOOM_EASE_MS = 220;
/** How far a flick keeps panning, as seconds of its release velocity. */
const PAN_GLIDE_S = 0.12;

function clamp(value: number, min: number, max: number): number {
  'worklet';
  return value < min ? min : value > max ? max : value;
}

type Nav = NativeStackNavigationProp<RootStackParamList>;
type ReaderRoute = RouteProp<RootStackParamList, 'Reader'>;
const MAX_IMAGE_FETCHES = 1;
const IMAGE_FETCH_RETRIES = 3;
/** Longest a jump waits for the scroll event that says it landed. */
const JUMP_SETTLE_TIMEOUT_MS = 500;
/** Bottom spacer under the webtoon strip so the last page clears the chrome. */
const STRIP_FOOTER_HEIGHT = 80;
/**
 * Height of the panel shown before the first and after the last page of a
 * chapter in strip mode. Tall enough that scrolling through it reads as
 * "continue", rather than something you cross by accident on a fling.
 */
const CHAPTER_TRANSITION_HEIGHT = 260;
/**
 * A page counts as in view when at least half of it shows, or when it fills at
 * least half the screen. The second is what reaches a webtoon page several
 * screens tall, which can never be half on screen; the first is what reaches a
 * short last page, so a chapter can still be read to the end.
 */
/** How long the reader's place from before an earlier chapter went in stays usable. */
const ANCHOR_TTL_MS = 2000;
/** How long the list gets to keep its own place after an earlier chapter goes in. */
const ANCHOR_CHECK_MS = 300;
const HALF_VISIBLE = { itemVisiblePercentThreshold: 50 };
const FILLS_HALF_SCREEN = { viewAreaCoveragePercentThreshold: 50 };

let activeImageFetches = 0;
const imageFetchQueue: (() => void)[] = [];

export function ReaderScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<Nav>();
  const { params } = useRoute<ReaderRoute>();
  const { width, height } = useWindowDimensions();
  const engine = getEngine();
  const theme = useTheme();
  const listRef = useRef<FlatList>(null);

  // Open immersive: the page fills the screen and a single tap reveals the
  // top/bottom chrome (tap again to hide).
  const [chrome, setChrome] = useState(false);
  // Per-series reading mode: a manhwa keeps Webtoon, a manga keeps its own
  // paged layout, and brand-new titles inherit the most recent pick.
  const mode = useReaderMode(params.sourceId, params.mangaUrl);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  /** Groups page shapes by title (see reader/stripLayout). */
  const series = `${params.sourceId}|${params.mangaUrl}`;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  // The page the menu acts on: the one long-pressed, or the current one when
  // the menu is opened from the top bar. Keyed like the list's items.
  const [menuPage, setMenuPage] = useState('');
  // Flips only when a gesture ends, never during one: a React render of this
  // screen mid-pinch is what made zooming stutter.
  const [zoomed, setZoomed] = useState(false);
  // Controlled per-page reload counters so the page menu's Reload (or the
  // error Retry button) can force a fresh fetch of a specific page. Keyed by the item key,
  // which is chapter-scoped — page indices repeat across chapters.
  const [reloadTokens, setReloadTokens] = useState<Record<string, number>>({});
  const retryPage = useCallback(
    (key: string) => setReloadTokens(m => ({ ...m, [key]: (m[key] ?? 0) + 1 })),
    [],
  );
  /** Reloads whichever page is currently in view (after a WebView check). */
  const retryCurrentPage = useCallback(() => {
    if (currentRef.current) retryPage(currentRef.current);
  }, [retryPage]);

  // Zoom runs on React Native's own Animated values with the native driver:
  // gestures set them from JS, and the transform is applied on the UI thread
  // with no React render in between. The Reanimated version lost its updates
  // in this app: a pinch reached 2x in the gesture but the page stayed 1x on
  // screen, or caught up one gesture late, which read as lag and sticking.
  const zoomAnim = useRef({
    scale: new Animated.Value(1),
    tx: new Animated.Value(0),
    ty: new Animated.Value(0),
  }).current;
  // Where the zoom is, mirrored in JS: native-driven values can't be read back.
  const zoomNow = useRef({ scale: 1, tx: 0, ty: 0 });
  // Captured when a gesture starts, so the point under the fingers stays put.
  const gestureStart = useRef({ scale: 1, tx: 0, ty: 0, contentX: 0, contentY: 0 });
  const zoomAnimation = useRef<Animated.CompositeAnimation | null>(null);

  // Values only take the native path once a native animation has used them;
  // until then setValue would go through React and lag again.
  useEffect(() => {
    Animated.parallel(
      [zoomAnim.scale, zoomAnim.tx, zoomAnim.ty].map(v =>
        Animated.timing(v, { toValue: v === zoomAnim.scale ? 1 : 0, duration: 0, useNativeDriver: true }),
      ),
    ).start();
  }, [zoomAnim]);

  /** Moves the zoom, at once (following a finger) or eased (on release, double-tap). */
  const setZoom = useCallback(
    (next: { scale: number; tx: number; ty: number }, animate = false) => {
      zoomAnimation.current?.stop();
      zoomAnimation.current = null;
      zoomNow.current = next;
      if (!animate) {
        zoomAnim.scale.setValue(next.scale);
        zoomAnim.tx.setValue(next.tx);
        zoomAnim.ty.setValue(next.ty);
        return;
      }
      const ease = { duration: ZOOM_EASE_MS, easing: Easing.out(Easing.cubic), useNativeDriver: true };
      const run = Animated.parallel([
        Animated.timing(zoomAnim.scale, { toValue: next.scale, ...ease }),
        Animated.timing(zoomAnim.tx, { toValue: next.tx, ...ease }),
        Animated.timing(zoomAnim.ty, { toValue: next.ty, ...ease }),
      ]);
      zoomAnimation.current = run;
      run.start(() => {
        if (zoomAnimation.current === run) zoomAnimation.current = null;
      });
    },
    [zoomAnim],
  );

  // Key of the furthest visible page. Read through a callback rather than
  // handed to the gesture directly: a ref captured inside a worklet gets frozen
  // by Reanimated, and writing to it afterwards warns on every scroll.
  const currentRef = useRef('');

  const resetZoom = useCallback(() => {
    setZoom({ scale: 1, tx: 0, ty: 0 }, true);
    setZoomed(false);
  }, [setZoom]);

  const downloadsHydrated = useDownloadsHydrated();
  const toggles = useReaderToggles();
  const holdForMenu = toggles.holdForMenu;


  // Hold the screen awake while reading. Always cleared on unmount, including
  // when the setting is turned off mid-chapter, so the flag can't leak into the
  // rest of the app.
  useEffect(() => {
    if (!toggles.keepScreenOn) return;
    void engine.setKeepScreenOn(true);
    return () => {
      void engine.setKeepScreenOn(false);
    };
  }, [toggles.keepScreenOn, engine]);

  // Reading order for the whole series, so the window knows what sits either
  // side of the chapter being read. One chapter per number, matched to the
  // opened chapter's group (see skipDuplicateChapters). Route params never
  // change, so this is worked out once, and a chapter in the loaded window
  // stays in it.
  const orderedChapters = useMemo(
    () =>
      skipDuplicateChapters(
        toReadingOrder(params.chapters ?? [params.chapter]),
        params.chapter,
        c => getDownloadEntry(params.sourceId, c.url)?.status === 'done',
      ),
    [params.chapters, params.chapter, params.sourceId],
  );

  // The loaded window. Several chapters are kept resolved at once and flattened
  // into one list, so reading across a boundary is plain scrolling rather than
  // a screen change. See `reader/chapterWindow.ts`.
  const [loadedChapters, setLoadedChapters] = useState<LoadedChapter[]>([]);
  const [activeUrl, setActiveUrl] = useState(params.chapter.url);
  const [activePage, setActivePage] = useState(Math.max(0, params.initialPage ?? 0));
  const [loadError, setLoadError] = useState<string | null>(null);
  const inFlight = useRef(new Set<string>());
  const activeUrlRef = useRef(activeUrl);
  activeUrlRef.current = activeUrl;
  // The webtoon strip keeps earlier chapters loaded; see insertChapter.
  const keepEarlierRef = useRef(!isPaged(mode));
  keepEarlierRef.current = !isPaged(mode);

  // An earlier chapter goes in above the reader, and the list keeps their
  // place by shifting the scroll offset to match. That only works while the
  // list is still. Mid-jump, the jump lands inside the chapter that was just
  // added; mid-scroll, a scroll event from before the shift can arrive after
  // it, and the list lays itself out around the old offset. Either way the
  // reader ends up in the earlier chapter, which then counts as current and
  // preloads the one before it. So earlier chapters wait in `heldInserts`
  // until the list is still. Opening the reader is a jump too: it positions
  // on the requested page.
  const jumping = useRef(true);
  const dragging = useRef(false);
  const flinging = useRef(false);
  const heldInserts = useRef<(() => void)[]>([]);
  const releaseHeldInserts = useCallback(() => {
    if (jumping.current || dragging.current || flinging.current) return;
    for (const insert of heldInserts.current.splice(0)) insert();
  }, []);
  /** Scroll offset along the list as of the last scroll event. */
  const scrollOffset = useRef(0);
  /** The list's items, for callbacks that outlive a render. */
  const itemsRef = useRef<ReaderItem[]>([]);
  /** Exact offset of an item, for the current layout (set each render). */
  const offsetOf = useRef<(index: number) => number>(() => 0);
  /**
   * The page at the top of the screen when an earlier chapter went in above,
   * how far into it the screen started, and the scroll offset then (see the
   * effect that uses it).
   */
  const insertAnchor = useRef<{
    key: string;
    within: number;
    offset: number;
    before: ReaderItem[];
    time: number;
  } | null>(null);
  const rememberAnchor = useCallback(() => {
    // Several held inserts can go in together, and a chapter can be inserted
    // twice (the second changes nothing). The place from before the first is
    // the one to keep; a stale one must never pull the reader back later.
    const pending = insertAnchor.current;
    if (pending && Date.now() - pending.time < ANCHOR_TTL_MS) return;
    const order = itemsRef.current;
    const at = scrollOffset.current;
    let top = -1;
    while (top + 1 < order.length && offsetOf.current(top + 1) <= at) top++;
    // A transition panel's key changes once the chapter it stands for loads.
    if (top >= 0 && order[top].kind !== 'page') top++;
    if (top < 0 || top >= order.length) return;
    insertAnchor.current = {
      key: order[top].key,
      within: at - offsetOf.current(top),
      offset: at,
      before: order,
      time: Date.now(),
    };
  }, []);

  /**
   * Resolves a chapter's pages and slots it into the window. Downloaded
   * chapters read from local storage; everything else goes to the source.
   */
  const ensureChapter = useCallback(
    async (chapter: ChapterDto | undefined) => {
      if (!chapter || !downloadsHydrated) return;
      const url = chapter.url;
      if (inFlight.current.has(url)) return;
      inFlight.current.add(url);
      try {
        const entry = getDownloadEntry(params.sourceId, url);
        const offlineCount = entry?.status === 'done' ? entry.pageCount : 0;
        const pages =
          offlineCount > 0
            ? Array.from({ length: offlineCount }, (_, i) => ({ index: i }))
            : await loadPages(params.sourceId, url, chapter.memo);
        const insert = () =>
          setLoadedChapters(prev =>
            insertChapter(
              prev,
              { chapter, pages, offline: offlineCount > 0 },
              orderedChapters,
              activeUrlRef.current,
              MAX_LOADED_CHAPTERS,
              keepEarlierRef.current,
            ),
          );
        const rank = (u: string) => orderedChapters.findIndex(c => c.url === u);
        const earlier = rank(url) < rank(activeUrlRef.current);
        // An earlier chapter goes in above the reader, and its last page is
        // what ends up across the top edge. Measure that page first so it
        // arrives at its real height: one that grows while straddling the edge
        // pushes everything below it down, and nothing can hold the reader's
        // page still against that.
        const last = pages[pages.length - 1];
        if (earlier && !isPaged(modeRef.current) && last) {
          await measurePage(params.sourceId, series, url, last, offlineCount > 0);
        }
        if (earlier) {
          heldInserts.current.push(() => {
            if (!isPaged(modeRef.current)) rememberAnchor();
            insert();
          });
          releaseHeldInserts();
        } else {
          insert();
        }
      } catch (e) {
        // Only the chapter the reader was opened on is worth surfacing; a
        // failed preload of a neighbour just means its transition panel stays.
        if (url === params.chapter.url) {
          setLoadError(e instanceof Error ? e.message : 'Could not load this chapter');
        }
      } finally {
        inFlight.current.delete(url);
      }
    },
    [
      downloadsHydrated,
      orderedChapters,
      params.sourceId,
      params.chapter.url,
      series,
      releaseHeldInserts,
      rememberAnchor,
    ],
  );

  // Open on the requested chapter, then keep its neighbours warm. Preloading is
  // what removes the transition panel at the boundary: by the time the last
  // page is on screen the next chapter is already part of the list.
  useEffect(() => {
    void ensureChapter(params.chapter);
  }, [ensureChapter, params.chapter]);

  useEffect(() => {
    if (loadedChapters.length === 0) return;
    const { prev, next } = neighboursOf(orderedChapters, activeUrl);
    void ensureChapter(next);
    void ensureChapter(prev);
  }, [activeUrl, loadedChapters.length, orderedChapters, ensureChapter]);

  const items = useMemo(
    () =>
      buildReaderItems(loadedChapters, orderedChapters, { transitionsBetween: isPaged(mode) }),
    [loadedChapters, orderedChapters, mode],
  );

  const activeChapter = useMemo(
    () => loadedChapters.find(l => l.chapter.url === activeUrl)?.chapter ?? params.chapter,
    [loadedChapters, activeUrl, params.chapter],
  );
  const activeEntry = loadedChapters.find(l => l.chapter.url === activeUrl);
  const total = activeEntry?.pages.length ?? 0;
  const current = activePage;
  const loading = loadedChapters.length === 0 && !loadError;
  const error = loadError;
  const horizontal = isHorizontal(mode);
  const paged = isPaged(mode);
  const inverted = mode === 'rtl';

  const toggleChrome = useCallback(() => setChrome(c => !c), []);

  // Manual Cloudflare clearance: open the manga page in the in-app WebView (it
  // shares the engine's cookie jar) so the user can solve a challenge by hand.
  const onOpenInWebView = useCallback(async () => {
    try {
      const url = await engine.getMangaWebUrl(params.sourceId, params.mangaUrl);
      if (!url) {
        notify('No web address for this source');
        return;
      }
      const cleared = await engine.openInWebView(url);
      // A new clearance means whatever failed is worth another try right away.
      if (cleared) {
        if (loadError) {
          setLoadError(null);
          void ensureChapter(params.chapter);
        } else {
          retryCurrentPage();
        }
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Could not open the page');
    }
  }, [engine, params.sourceId, params.mangaUrl, params.chapter, loadError, ensureChapter, retryCurrentPage]);

  // Resolve the menu's page to a local file:// uri (cache-backed, so this is
  // cheap once the page has rendered) for the save/share actions.
  const resolveMenuPageUri = useCallback(async (): Promise<string | null> => {
    const item = itemsRef.current.find(i => i.key === menuPage);
    if (item?.kind !== 'page') return null;
    try {
      const image = item.offline
        ? await engine.fetchDownloadedImage(
            params.sourceId,
            getDownloadedChapterUrl(params.sourceId, item.chapter.url),
            item.page.index,
          )
        : await engine.fetchImage(params.sourceId, item.page);
      return image.uri;
    } catch {
      return null;
    }
  }, [menuPage, engine, params.sourceId]);

  const onSavePage = useCallback(async () => {
    setMenuOpen(false);
    const uri = await resolveMenuPageUri();
    if (!uri) {
      notify('This page has not loaded yet');
      return;
    }
    try {
      await engine.saveImageToGallery(uri);
      notify('Saved to gallery');
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Could not save the page');
    }
  }, [resolveMenuPageUri, engine]);

  const onSharePage = useCallback(async () => {
    setMenuOpen(false);
    const uri = await resolveMenuPageUri();
    if (!uri) {
      notify('This page has not loaded yet');
      return;
    }
    try {
      await engine.shareImage(uri);
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Could not share the page');
    }
  }, [resolveMenuPageUri, engine]);

  const onUseAsCover = useCallback(async () => {
    setMenuOpen(false);
    const uri = await resolveMenuPageUri();
    if (!uri) {
      notify('This page has not loaded yet');
      return;
    }
    try {
      const saved = await engine.saveCustomCover(
        uri,
        mangaCoverKey(params.sourceId, params.mangaUrl),
      );
      setMangaCover(params.sourceId, params.mangaUrl, saved);
      notify('Cover updated');
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Could not set cover');
    }
  }, [resolveMenuPageUri, engine, params.sourceId, params.mangaUrl]);

  const onReloadPage = useCallback(() => {
    setMenuOpen(false);
    if (menuPage) retryPage(menuPage);
  }, [menuPage, retryPage]);

  // At a chapter boundary the menu's page can belong to the other chapter.
  const menuItem = items.find(i => i.key === menuPage);
  const menuChapter = menuItem?.kind === 'page' ? menuItem.chapter : activeChapter;

  // The menu shows the page it acts on. The reader already keeps every image
  // it resolved, so the preview is normally free; if the page is still loading
  // the sheet shows a spinner and fills in as soon as it lands.
  const menuPageKey =
    menuItem?.kind === 'page'
      ? pageShapeKey(params.sourceId, menuItem.chapter.url, menuItem.page.index)
      : '';
  useResolvedImagesTick(menuOpen);
  const menuPreviewImage = menuOpen && menuPageKey ? resolvedImages.get(menuPageKey) : undefined;
  // The top bar opens the menu on whichever page counts as current, which in
  // the strip can be a neighbour of the one meant. These move the menu's
  // target; the reader follows it (see selectMenuPage) so pages outside the
  // list's render window are mounted and loaded.
  const menuPrevPage = adjacentPageKey(items, menuPage, -1);
  const menuNextPage = adjacentPageKey(items, menuPage, 1);

  const onDownloadChapter = useCallback(() => {
    setMenuOpen(false);
    const manga: MangaDto = {
      sourceId: params.sourceId,
      url: params.mangaUrl,
      title: params.mangaTitle ?? menuChapter.name,
      thumbnailUrl: params.mangaThumbnailUrl,
      genres: [],
      status: 'unknown',
      initialized: false,
    };
    enqueueDownload(manga, menuChapter);
    notify('Chapter queued for download');
    offerToAddToLibrary(manga);
  }, [params, menuChapter]);

  // Track the FURTHEST visible page, not the topmost: at the bottom of a
  // webtoon strip the previous page still occupies the top of the viewport, so
  // the topmost index would stop at N-1 and the chapter would never read out.
  //
  // The list spans several chapters, so this also decides which chapter is
  // "current" — that is the only thing a boundary changes now.
  itemsRef.current = items;
  const activeRef = useRef({ url: activeUrl, page: activePage });
  activeRef.current = { url: activeUrl, page: activePage };

  const onViewable = useRef((viewableItems: ViewToken[]) => {
    let furthest: ReaderItem | null = null;
    let furthestIndex = -1;
    for (const v of viewableItems) {
      if (v.index == null || v.index <= furthestIndex) continue;
      const item = itemsRef.current[v.index];
      if (item?.kind !== 'page') continue;
      furthest = item;
      furthestIndex = v.index;
    }
    if (!furthest) return;

    const prevUrl = activeRef.current.url;
    if (furthest.chapter.url !== prevUrl) {
      // Only a scroll the reader makes moves them into another chapter.
      // Layout settling (a chapter prepended above, pages above growing as
      // they load) can put a neighbour's page in view for a frame; following
      // that would make it current and preload the chapter before it, which
      // shifts the list again.
      if (!dragging.current && !flinging.current) return;
      // Moving forward past a chapter means it was read to the end — the last
      // page may be taller than the viewport and never cross the visibility
      // threshold on its own.
      const order = itemsRef.current;
      const leavingForward =
        order.findIndex(i => i.kind === 'page' && i.chapter.url === prevUrl) <
        order.findIndex(i => i.kind === 'page' && i.chapter.url === furthest!.chapter.url);
      if (leavingForward) setChaptersRead(furthest.chapter.sourceId, [prevUrl], true);
      setActiveUrl(furthest.chapter.url);
    }
    setActivePage(furthest.pageIndex);
    currentRef.current = furthest.key;
  }).current;

  // The list reports each rule separately; a page in view by either counts.
  const inViewByRule = useRef<[ViewToken[], ViewToken[]]>([[], []]);
  const viewabilityPairs = useRef(
    [HALF_VISIBLE, FILLS_HALF_SCREEN].map((viewabilityConfig, rule) => ({
      viewabilityConfig,
      onViewableItemsChanged: ({ viewableItems }: { viewableItems: ViewToken[] }) => {
        inViewByRule.current[rule] = viewableItems;
        const seen = new Set<string>();
        const union: ViewToken[] = [];
        for (const token of [...inViewByRule.current[0], ...inViewByRule.current[1]]) {
          if (seen.has(token.key)) continue;
          seen.add(token.key);
          union.push(token);
        }
        onViewable(union);
      },
    })),
  ).current;

  const { prev: prevChapter, next: nextChapter } = useMemo(
    () => neighboursOf(orderedChapters, activeUrl),
    [orderedChapters, activeUrl],
  );

  // Persist reading progress (furthest page) — debounced while reading, then
  // flushed on exit. Works for any source, library or not.
  const progressRef = useRef({ chapter: activeChapter, page: 0, total: 0 });
  useEffect(() => {
    if (total <= 0) return;
    progressRef.current = { chapter: activeChapter, page: current + 1, total };
    const t = setTimeout(() => {
      recordProgress(params.sourceId, params.mangaUrl, current + 1, total, activeChapter);
      recordChapterProgress(params.sourceId, activeChapter.url, current + 1, total);
    }, 600);
    return () => clearTimeout(t);
  }, [current, total, activeChapter, params.sourceId, params.mangaUrl]);

  useEffect(() => {
    return () => {
      const { chapter, page, total: t } = progressRef.current;
      if (t > 0) {
        recordProgress(params.sourceId, params.mangaUrl, page, t, chapter);
        recordChapterProgress(params.sourceId, chapter.url, page, t);
      }
    };
  }, [params.sourceId, params.mangaUrl]);

  /** Key of the item the current jump is aiming for. */
  const scrollTarget = useRef<string | null>(null);
  /** Offset the current jump reports once it has landed. */
  const jumpOffset = useRef<number | null>(null);
  const jumpTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** The jump has landed (or given up): let held-back earlier chapters in. */
  const settleJump = useCallback(() => {
    if (jumpTimeout.current) clearTimeout(jumpTimeout.current);
    jumpTimeout.current = null;
    jumping.current = false;
    scrollTarget.current = null;
    jumpOffset.current = null;
    releaseHeldInserts();
  }, [releaseHeldInserts]);

  /** Scrolls to the current target. Both layouts give exact offsets, so it lands. */
  const attemptScroll = useCallback(() => {
    const key = scrollTarget.current;
    if (!key) return;
    // Looked up now, not when the jump was asked for.
    const index = itemsRef.current.findIndex(item => item.key === key);
    if (index < 0) {
      settleJump();
      return;
    }
    const target = offsetOf.current(index);
    jumpOffset.current = target;
    listRef.current?.scrollToIndex({ index, animated: false });
    // This is the page in view now. Viewability catches up a little later,
    // and paged modes restore this key when a held chapter goes in on landing.
    currentRef.current = key;
    // It has landed when a scroll event reports the target (see onScroll). If
    // the list was already there no event comes; past the end of the content
    // it reports a smaller offset. The timeout covers both.
    if (Math.abs(scrollOffset.current - target) < 1) requestAnimationFrame(settleJump);
    if (jumpTimeout.current) clearTimeout(jumpTimeout.current);
    jumpTimeout.current = setTimeout(settleJump, JUMP_SETTLE_TIMEOUT_MS);
  }, [settleJump]);

  /** Jumps to an item by key, on the next frame unless asked otherwise. */
  const scrollToKey = useCallback(
    (key: string, nextFrame = true) => {
      scrollTarget.current = key;
      jumping.current = true;
      if (nextFrame) requestAnimationFrame(attemptScroll);
      else attemptScroll();
    },
    [attemptScroll],
  );

  /** Scrolls to a page of the active chapter (used by the slider). */
  const goToPage = useCallback(
    (index: number) => {
      const clamped = Math.max(0, Math.min(index, total - 1));
      setActivePage(clamped);
      const target = indexOfPage(items, activeUrl, clamped);
      if (target < 0) return;
      scrollToKey(items[target].key, false);
    },
    [total, items, activeUrl, scrollToKey],
  );

  /**
   * Moves the menu's target and the reader to that page. Scrolling there makes
   * the list mount the page, so its image loads even when it was outside the
   * render window; stepping with the arrows otherwise stopped loading previews
   * a few pages past the current one.
   */
  const selectMenuPage = useCallback(
    (key: string) => {
      if (!key) return;
      setMenuPage(key);
      const item = itemsRef.current.find(i => i.key === key);
      if (item?.kind !== 'page') return;
      setActiveUrl(item.chapter.url);
      setActivePage(item.pageIndex);
      scrollToKey(key, false);
    },
    [scrollToKey],
  );

  // Live scrub: paged modes jump per page (snappy); the webtoon strip commits on
  // release to avoid thrashing the variable-height list mid-drag.
  const onSliderSeek = useCallback(
    (index: number) => {
      if (paged) goToPage(index);
    },
    [paged, goToPage],
  );
  const onSliderSeekEnd = useCallback((index: number) => goToPage(index), [goToPage]);

  /**
   * Jumps to another chapter without leaving the screen: load it if needed,
   * then scroll to it in the shared list. Used by the prev/next chrome buttons
   * and the transition panels.
   */
  const openChapter = useCallback(
    async (chapter?: ChapterDto, startAtEnd = false) => {
      if (!chapter) return;
      recordRead(
        {
          sourceId: params.sourceId,
          url: params.mangaUrl,
          title: params.mangaTitle ?? chapter.name,
          thumbnailUrl: params.mangaThumbnailUrl,
          genres: [],
          status: 'unknown',
          initialized: false,
        },
        chapter,
      );
      // Queue the jump before loading. A chapter that's already in the window
      // (the usual case: neighbours are preloaded) doesn't change
      // `loadedChapters`, so the jump effect is poked directly instead.
      pendingJump.current = { url: chapter.url, atEnd: startAtEnd };
      setJumpRequest(n => n + 1);
      await ensureChapter(chapter);
    },
    [ensureChapter, params.sourceId, params.mangaUrl, params.mangaTitle, params.mangaThumbnailUrl],
  );

  // A jump can only be performed once the target's pages are in `items`, which
  // is a render later than the load resolving.
  const pendingJump = useRef<{ url: string; atEnd: boolean } | null>(null);
  const [jumpRequest, setJumpRequest] = useState(0);

  // In paged modes, preloading an earlier chapter prepends cells. FlatList
  // does not maintain the visible item for horizontal/paged lists, so restore
  // the same page key at its new index after the data window changes.
  const previousPagedKeys = useRef<string[]>([]);
  useEffect(() => {
    if (!paged) {
      previousPagedKeys.current = [];
      return;
    }
    const key = currentRef.current;
    const previousKeys = previousPagedKeys.current;
    previousPagedKeys.current = items.map(item => item.key);
    if (!key) return;
    const previousIndex = previousKeys.indexOf(key);
    const index = items.findIndex(item => item.key === key);
    if (previousIndex < 0 || index < 0 || previousIndex === index) return;
    scrollToKey(key);
  }, [items, paged, scrollToKey]);

  useEffect(() => {
    const jump = pendingJump.current;
    if (!jump) return;
    const entry = loadedChapters.find(l => l.chapter.url === jump.url);
    if (!entry || entry.pages.length === 0) return;
    pendingJump.current = null;
    const page = jump.atEnd ? entry.pages.length - 1 : 0;
    const target = indexOfPage(items, jump.url, page);
    if (target < 0) return;
    setActiveUrl(jump.url);
    setActivePage(page);
    scrollToKey(items[target].key);
  }, [loadedChapters, items, jumpRequest, scrollToKey]);

  // Resume: position on the requested page once the opening chapter is in.
  const resumed = useRef(false);
  useEffect(() => {
    const wanted = params.startAtEnd ? -1 : params.initialPage ?? 0;
    if (resumed.current || items.length === 0) return;
    const entry = loadedChapters.find(l => l.chapter.url === params.chapter.url);
    if (!entry) return;
    resumed.current = true;
    const page = wanted < 0 ? entry.pages.length - 1 : Math.min(wanted, entry.pages.length - 1);
    const target = indexOfPage(items, params.chapter.url, page);
    if (target <= 0) {
      settleJump();
      return;
    }
    setActivePage(page);
    scrollToKey(items[target].key);
  }, [
    items,
    loadedChapters,
    params.chapter.url,
    params.initialPage,
    params.startAtEnd,
    scrollToKey,
    settleJump,
  ]);

  // The strip's layout, worked out rather than measured. Pages differ wildly in
  // height (a webtoon page can be ten screens tall), so the list's own
  // estimates for cells it hasn't rendered swing every time a page loads, and
  // keeping the reader's place against those swings made the strip drift.
  // Every cell's height comes from here instead: a transition is fixed, a page
  // is the screen width times its image's shape once known, or a placeholder
  // shape until then. Cells render at exactly these heights.
  const [layoutVersion, setLayoutVersion] = useState(0);
  const layoutBumpQueued = useRef(false);
  const onPageMeasured = useCallback(() => {
    // Many pages can finish in one frame; relayout once.
    if (layoutBumpQueued.current) return;
    layoutBumpQueued.current = true;
    requestAnimationFrame(() => {
      layoutBumpQueued.current = false;
      setLayoutVersion(v => v + 1);
    });
  }, []);
  const stripLayout = useMemo(
    () => ({
      ...buildStripLayout(items, params.sourceId, series, width, CHAPTER_TRANSITION_HEIGHT),
      // Page shapes live outside React; this is what says they changed.
      version: layoutVersion,
    }),
    [items, width, params.sourceId, series, layoutVersion],
  );
  offsetOf.current = paged
    ? index => index * (horizontal ? width : height)
    : index => stripLayout.offsets[index] ?? 0;

  // The list keeps the reader's place when an earlier chapter goes in above
  // (maintainVisibleContentPosition): it shifts the scroll offset by the new
  // chapter's height and reports the scroll. Now and then it doesn't: the
  // offset stays put, the screen shows the start of the chapter that just went
  // in, its page numbers show in the bar, and scrolling on from there makes it
  // current. So once the list has had a moment, if the offset still hasn't
  // moved, the page that was at the top goes back where it was. Correcting a
  // shift that did happen would double it, so it only steps in when none did.
  useEffect(() => {
    const anchor = insertAnchor.current;
    // Only once the chapter is in: this can run for a render from before it.
    if (paged || !anchor || items === anchor.before) return;
    if (Date.now() - anchor.time > ANCHOR_TTL_MS) {
      insertAnchor.current = null;
      return;
    }
    const timer = setTimeout(() => {
      if (insertAnchor.current !== anchor) return;
      insertAnchor.current = null;
      if (dragging.current || flinging.current || jumping.current) return;
      if (scrollOffset.current !== anchor.offset) return;
      const index = itemsRef.current.findIndex(item => item.key === anchor.key);
      if (index < 0) return;
      listRef.current?.scrollToOffset({
        offset: offsetOf.current(index) + anchor.within,
        animated: false,
      });
    }, ANCHOR_CHECK_MS);
    return () => clearTimeout(timer);
  }, [items, paged]);

  const renderItem = useCallback(
    ({ item, index }: { item: ReaderItem; index: number }) =>
      item.kind === 'transition' ? (
        <ChapterTransition
          direction={item.direction}
          from={item.from}
          to={item.to}
          ready={item.ready}
          // In a paged viewer every cell must be exactly one screen, tall and
          // wide, or getItemLayout's uniform maths breaks. Without an explicit
          // width a transition in the left/right modes shrank to its text and
          // every page after it was laid out off by the difference.
          width={width}
          height={paged ? height : CHAPTER_TRANSITION_HEIGHT}
          onPress={() => void openChapter(item.to, item.direction === 'prev')}
        />
      ) : (
        <ReaderPage
          sourceId={params.sourceId}
          chapterUrl={item.chapter.url}
          downloaded={item.offline}
          page={item.page}
          width={width}
          screenHeight={height}
          series={series}
          stripHeight={stripLayout.lengths[index] ?? width * PLACEHOLDER_RATIO}
          onMeasured={onPageMeasured}
          layout={paged ? 'page' : 'strip'}
          reloadToken={reloadTokens[item.key] ?? 0}
          onRetry={() => retryPage(item.key)}
          onOpenWebView={onOpenInWebView}
        />
      ),
    [
      params.sourceId,
      openChapter,
      width,
      height,
      paged,
      reloadTokens,
      retryPage,
      onOpenInWebView,
      stripLayout,
      onPageMeasured,
      series,
    ],
  );

  // Reset zoom when switching reading modes (the list remounts via key).
  useEffect(() => {
    resetZoom();
  }, [mode, resetZoom]);

  // The remounted list opens on the page being read, not at its top. Read once
  // per mode (that's all `mode` is doing here); at first there's nothing yet.
  const reopenKey = useMemo(() => (mode ? currentRef.current : ''), [mode]);
  const reopenIndex = reopenKey ? items.findIndex(item => item.key === reopenKey) : -1;

  // Pinch anchors on the fingers (and follows them, so two fingers can pan as
  // they zoom), pan and scale stay within the page, and double-tap zooms
  // toward the tapped point or back out. The handlers are plain functions, not
  // inline arrows, so they run as ordinary JS (`runOnJS(true)`) with their refs
  // intact instead of being turned into worklets.
  const zoomGeometry = useRef({ width, height, paged, horizontal });
  zoomGeometry.current = { width, height, paged, horizontal };
  const zoomedRef = useRef(zoomed);
  zoomedRef.current = zoomed;
  const markZoomed = useCallback((value: boolean) => {
    if (zoomedRef.current !== value) setZoomed(value);
  }, []);

  /**
   * The page at a gesture's y, as an item key, or '' on a chapter transition.
   * Gesture Handler reports the point in the zoom layer's own coordinates,
   * with the zoom already undone, so in the strip it's the scroll offset plus
   * y. Paged modes show one item: the offset over the page size.
   */
  const pageAt = useCallback((y: number): string => {
    const { width: w, height: h, paged: pagedNow, horizontal: sideways } = zoomGeometry.current;
    const order = itemsRef.current;
    let index = -1;
    if (pagedNow) {
      index = Math.round(scrollOffset.current / (sideways ? w : h));
    } else {
      const at = scrollOffset.current + y;
      while (index + 1 < order.length && offsetOf.current(index + 1) <= at) index++;
    }
    const item = order[index];
    return item?.kind === 'page' ? item.key : '';
  }, []);

  /** Largest translation that keeps the scaled page covering the screen. */
  const zoomBounds = useCallback((s: number) => {
    const { width: w, height: h } = zoomGeometry.current;
    return { x: ((s - 1) * w) / 2, y: ((s - 1) * h) / 2 };
  }, []);

  const onPinchStart = useCallback(
    (e: GestureStateChangeEvent<PinchGestureHandlerEventPayload>) => {
      zoomAnimation.current?.stop();
      const now = zoomNow.current;
      const { width: w, height: h } = zoomGeometry.current;
      gestureStart.current = {
        ...now,
        // The page point under the fingers, in unzoomed coordinates.
        contentX: (e.focalX - w / 2 - now.tx) / now.scale,
        contentY: (e.focalY - h / 2 - now.ty) / now.scale,
      };
    },
    [],
  );
  const onPinchUpdate = useCallback(
    (e: GestureUpdateEvent<PinchGestureHandlerEventPayload>) => {
      const start = gestureStart.current;
      const { width: w, height: h } = zoomGeometry.current;
      const s = clamp(start.scale * e.scale, 1, MAX_SCALE);
      const b = zoomBounds(s);
      setZoom({
        scale: s,
        tx: clamp(e.focalX - w / 2 - start.contentX * s, -b.x, b.x),
        ty: clamp(e.focalY - h / 2 - start.contentY * s, -b.y, b.y),
      });
    },
    [setZoom, zoomBounds],
  );
  const onPinchEnd = useCallback(() => {
    if (zoomNow.current.scale <= 1.02) {
      setZoom({ scale: 1, tx: 0, ty: 0 }, true);
      markZoomed(false);
    } else {
      markZoomed(true);
    }
  }, [setZoom, markZoomed]);

  const onPanStart = useCallback(() => {
    zoomAnimation.current?.stop();
    gestureStart.current = { ...zoomNow.current, contentX: 0, contentY: 0 };
  }, []);
  const onPanUpdate = useCallback(
    (e: GestureUpdateEvent<PanGestureHandlerEventPayload>) => {
      const start = gestureStart.current;
      const b = zoomBounds(start.scale);
      setZoom({
        scale: start.scale,
        tx: clamp(start.tx + e.translationX, -b.x, b.x),
        // In the strip, vertical drags scroll the list instead (see below).
        ty: zoomGeometry.current.paged ? clamp(start.ty + e.translationY, -b.y, b.y) : start.ty,
      });
    },
    [setZoom, zoomBounds],
  );
  const onPanEnd = useCallback(
    (e: GestureStateChangeEvent<PanGestureHandlerEventPayload>) => {
      // A little glide in the direction of the flick, eased to a stop.
      const now = zoomNow.current;
      const b = zoomBounds(now.scale);
      setZoom(
        {
          scale: now.scale,
          tx: clamp(now.tx + e.velocityX * PAN_GLIDE_S, -b.x, b.x),
          ty: zoomGeometry.current.paged
            ? clamp(now.ty + e.velocityY * PAN_GLIDE_S, -b.y, b.y)
            : now.ty,
        },
        true,
      );
    },
    [setZoom, zoomBounds],
  );

  const onDoubleTap = useCallback(
    (e: GestureStateChangeEvent<TapGestureHandlerEventPayload>) => {
      if (zoomNow.current.scale > 1.02) {
        setZoom({ scale: 1, tx: 0, ty: 0 }, true);
        markZoomed(false);
        return;
      }
      const { width: w, height: h } = zoomGeometry.current;
      const s = DOUBLE_TAP_SCALE;
      const b = zoomBounds(s);
      setZoom(
        {
          scale: s,
          tx: clamp((e.x - w / 2) * (1 - s), -b.x, b.x),
          ty: clamp((e.y - h / 2) * (1 - s), -b.y, b.y),
        },
        true,
      );
      markZoomed(true);
    },
    [setZoom, zoomBounds, markZoomed],
  );
  const onSingleTap = useCallback(() => toggleChrome(), [toggleChrome]);
  // Opens the page menu for the page under the finger. It used to reload a
  // page straight away: a finger resting on the screen blanked a page, and in
  // the strip it was whichever page counted as current, often a neighbour.
  const onLongPress = useCallback(
    (e: GestureStateChangeEvent<LongPressGestureHandlerEventPayload>) => {
      const key = pageAt(e.y);
      if (!key) return;
      setMenuPage(key);
      setMenuOpen(true);
    },
    [pageAt],
  );

  // The list's own scrolling, as a gesture that pinch and pan may take over. A
  // plain scroll view that starts dragging makes Gesture Handler cancel every
  // gesture, so in the side-swiping modes a pinch's first sideways movement
  // turned the page and the zoom never happened. (Gesture Handler's ScrollView
  // refuses to be interrupted at all, which blocked pinching everywhere.)
  const scrollGesture = useMemo(() => Gesture.Native().disallowInterruption(false), []);
  const renderScroll = useCallback(
    (props: ScrollViewProps) => <GestureScrollView {...props} gesture={scrollGesture} />,
    [scrollGesture],
  );

  const gesture = useMemo(() => {
    const pinch = Gesture.Pinch()
      .runOnJS(true)
      .onStart(onPinchStart)
      .onUpdate(onPinchUpdate)
      .onEnd(onPinchEnd);

    // Only while zoomed. In the strip it takes sideways drags and leaves
    // up/down to the list, so a zoomed strip still scrolls; paged modes pan
    // both ways (their page swipes are off while zoomed).
    const pan = Gesture.Pan()
      .runOnJS(true)
      .enabled(zoomed)
      .maxPointers(1)
      .onStart(onPanStart)
      .onUpdate(onPanUpdate)
      .onEnd(onPanEnd);
    if (!paged) pan.activeOffsetX([-12, 12]).failOffsetY([-12, 12]);

    // Taps have no movement limit by default, so a quick page flick or pinch
    // counted as a tap and toggled the chrome. The double-tap's limit also
    // spans the gap between its two taps.
    const doubleTap = Gesture.Tap()
      .runOnJS(true)
      .numberOfTaps(2)
      .maxDuration(260)
      .maxDistance(40)
      .onEnd(onDoubleTap);

    const singleTap = Gesture.Tap()
      .runOnJS(true)
      .maxDuration(260)
      .maxDistance(12)
      .onEnd(onSingleTap);

    const longPress = Gesture.LongPress()
      .runOnJS(true)
      .minDuration(HOLD_FOR_MENU_MS)
      .onStart(onLongPress);

    // Pinch + pan run together; the tap family stays in its own Exclusive so the
    // single/double-tap disambiguation survives.
    return Gesture.Race(
      Gesture.Simultaneous(pinch, pan),
      holdForMenu
        ? Gesture.Exclusive(doubleTap, singleTap, longPress)
        : Gesture.Exclusive(doubleTap, singleTap),
    );
  }, [
    zoomed, paged, onPinchStart, onPinchUpdate, onPinchEnd, onPanStart, onPanUpdate, onPanEnd,
    onDoubleTap, onSingleTap, onLongPress, holdForMenu,
  ]);

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <StatusBar hidden={!chrome} animated />

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color="#fff" />
        </View>
      ) : error || total === 0 ? (
        <View style={styles.center}>
          <Icon name="globe" size={28} color="rgba(255,255,255,0.5)" />
          <Text style={styles.errorText}>
            {error ? "Couldn't load this chapter" : 'No pages found'}
          </Text>
          <Text style={styles.errorSub}>
            {error
              ? 'The source may be blocked (e.g. Cloudflare) or temporarily down.'
              : 'This chapter appears to be empty.'}
          </Text>
          {error ? (
            <>
              <Pressable
                onPress={onOpenInWebView}
                style={({ pressed }) => [styles.retryBtn, { opacity: pressed ? 0.8 : 1 }]}
              >
                <Icon name="globe" size={15} color="#000" />
                <Text style={styles.retryBtnText}>Open in WebView</Text>
              </Pressable>
              <Text style={[styles.errorSub, { marginTop: 12, paddingHorizontal: 24 }]}>
                Clear the check, then come back and retry. Still blocked? Go back and use
                {' '}Source &rarr; Migrate to another source.
              </Text>
            </>
          ) : null}
          <Pressable hitSlop={8} onPress={() => navigation.goBack()} style={{ marginTop: 14 }}>
            <Text style={styles.errorSub}>Go back</Text>
          </Pressable>
        </View>
      ) : (
        <GestureDetector gesture={gesture}>
          {/* Scale and translate are view properties applied on the UI thread,
              so zooming never redraws the pages themselves. */}
          <Animated.View
            style={[
              styles.zoomLayer,
              {
                transform: [
                  { translateX: zoomAnim.tx },
                  { translateY: zoomAnim.ty },
                  { scale: zoomAnim.scale },
                ],
              },
            ]}
          >
            <FlatList
              ref={listRef}
              key={mode}
              renderScrollComponent={renderScroll}
              initialScrollIndex={reopenIndex > 0 ? reopenIndex : undefined}
              data={items}
              keyExtractor={i => i.key}
              renderItem={renderItem}
              horizontal={horizontal}
              inverted={inverted}
              pagingEnabled={paged}
              // Paged modes lock page swipes while zoomed so a drag pans the
              // page; the strip keeps scrolling (touches are mapped through
              // the zoom, so it still tracks the finger 1:1).
              scrollEnabled={paged ? !zoomed : true}
              // Keep the render window small, or every scrolled-past full-res
              // page stays mounted and drawn and long chapters get
              // progressively laggier. Paged modes also detach off-screen
              // pages. The strip can't: Android then counts only on-screen
              // cells, so keeping the reader's place anchors on the second
              // visible page (or none, when one tall page fills the screen),
              // and the strip jumps as pages around it load. Memory was the
              // same either way when measured; it's the decoded image cache.
              removeClippedSubviews={paged}
              windowSize={7}
              maxToRenderPerBatch={3}
              initialNumToRender={3}
              showsVerticalScrollIndicator={false}
              showsHorizontalScrollIndicator={false}
              viewabilityConfigCallbackPairs={viewabilityPairs}
              onScroll={e => {
                const { x, y } = e.nativeEvent.contentOffset;
                const offset = horizontal ? x : y;
                scrollOffset.current = offset;
                const target = jumpOffset.current;
                if (target != null && Math.abs(offset - target) < 1) {
                  requestAnimationFrame(settleJump);
                }
              }}
              // Scrolling by hand ends any jump in progress.
              onScrollBeginDrag={() => {
                dragging.current = true;
                if (jumping.current) settleJump();
              }}
              onScrollEndDrag={() => {
                dragging.current = false;
                // A fling may follow; if not, the list is still now.
                setTimeout(releaseHeldInserts, 100);
              }}
              onMomentumScrollBegin={() => {
                flinging.current = true;
              }}
              onMomentumScrollEnd={() => {
                flinging.current = false;
                releaseHeldInserts();
              }}
              scrollEventThrottle={16}
              // Loading an earlier chapter prepends items; without this the
              // content under the reader's finger would jump down by its height.
              maintainVisibleContentPosition={
                paged ? undefined : { minIndexForVisible: 1 }
              }
              getItemLayout={
                paged
                  ? (_, index) => {
                      const size = horizontal ? width : height;
                      return { length: size, offset: size * index, index };
                    }
                  : (_, index) => ({
                      length: stripLayout.lengths[index] ?? 0,
                      offset: stripLayout.offsets[index] ?? 0,
                      index,
                    })
              }
              ListFooterComponent={
                paged ? null : <View style={{ height: STRIP_FOOTER_HEIGHT }} />
              }
            />
          </Animated.View>
        </GestureDetector>
      )}

      {chrome ? (
        <View style={[styles.topBar, { paddingTop: insets.top + 6 }]}>
          <Pressable hitSlop={10} onPress={() => navigation.goBack()}>
            <Icon name="back" size={24} color="#fff" />
          </Pressable>
          <Text numberOfLines={1} style={styles.chapterTitle}>
            {activeChapter.name}
          </Text>
          <View style={styles.topActions}>
            <Pressable
              hitSlop={10}
              onPress={() => {
                // Viewability may not have reported yet (opened on page 1).
                setMenuPage(
                  currentRef.current ||
                    (items.find(
                      i => i.kind === 'page' && i.chapter.url === activeUrl && i.pageIndex === activePage,
                    )?.key ??
                      ''),
                );
                setMenuOpen(true);
              }}
            >
              <Icon name="more" size={22} color="#fff" />
            </Pressable>
            <Pressable hitSlop={10} onPress={() => setSettingsOpen(true)}>
              <Icon name="settings" size={22} color="#fff" />
            </Pressable>
          </View>
        </View>
      ) : null}

      {chrome && total > 0 ? (
        <View style={[styles.bottomBar, { paddingBottom: insets.bottom + 12 }]}>
          <PageSlider
            page={current}
            total={total}
            accent={theme.colors.accent}
            inverted={inverted}
            onSeek={onSliderSeek}
            onSeekEnd={onSliderSeekEnd}
            // Start of the previous chapter, as in Mihon. Landing on its last
            // page left the next chapter's first page in view, which kept that
            // chapter active and made the button look dead.
            onPrevChapter={() => void openChapter(prevChapter)}
            onNextChapter={() => void openChapter(nextChapter)}
            hasPrev={!!prevChapter}
            hasNext={!!nextChapter}
          />
          <View style={styles.bottomRow}>
            <Pressable hitSlop={10} onPress={() => setSettingsOpen(true)} style={styles.modePill}>
              <Icon name={horizontal ? 'columns' : 'list'} size={16} color="#fff" />
              <Text style={styles.modePillText}>{labelFor(mode)}</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      <ReaderSettingsSheet
        visible={settingsOpen}
        mode={mode}
        keepScreenOn={toggles.keepScreenOn}
        onToggleKeepScreenOn={() => setReaderToggle('keepScreenOn', !toggles.keepScreenOn)}
        holdForMenu={holdForMenu}
        onToggleHoldForMenu={() => setReaderToggle('holdForMenu', !holdForMenu)}
        onSelect={m => {
          setReaderMode(m, params.sourceId, params.mangaUrl);
          setSettingsOpen(false);
        }}
        onClose={() => setSettingsOpen(false)}
      />

      <ReaderMenuSheet
        visible={menuOpen}
        downloadStatus={getDownloadEntry(params.sourceId, menuChapter.url)?.status}
        previewUri={menuPreviewImage ? previewUriFor(menuPreviewImage) : null}
        pageNumber={menuItem?.kind === 'page' ? menuItem.pageIndex + 1 : 0}
        pageCount={menuItem?.kind === 'page' ? menuItem.pageCount : 0}
        chapterName={menuChapter.name}
        onPrevPage={menuPrevPage ? () => selectMenuPage(menuPrevPage) : undefined}
        onNextPage={menuNextPage ? () => selectMenuPage(menuNextPage) : undefined}
        onReload={onReloadPage}
        onSave={onSavePage}
        onShare={onSharePage}
        onUseAsCover={onUseAsCover}
        onDownload={onDownloadChapter}
        onClose={() => setMenuOpen(false)}
      />
    </View>
  );
}

function labelFor(mode: ReaderMode): string {
  return READER_MODES.find(m => m.mode === mode)?.label ?? mode;
}

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function drainImageFetchQueue(): void {
  while (activeImageFetches < MAX_IMAGE_FETCHES && imageFetchQueue.length > 0) {
    const next = imageFetchQueue.shift();
    if (!next) return;
    activeImageFetches += 1;
    next();
  }
}

function enqueueNativeImageFetch(
  sourceId: string,
  page: PageDto,
  forceRefresh = false,
): Promise<ImageFileDto> {
  return new Promise((resolve, reject) => {
    const run = () => {
      fetchNativeImageWithRetry(sourceId, page, forceRefresh)
        .then(resolve)
        .catch(reject)
        .finally(() => {
          activeImageFetches = Math.max(0, activeImageFetches - 1);
          drainImageFetchQueue();
        });
    };
    imageFetchQueue.push(run);
    drainImageFetchQueue();
  });
}

async function fetchNativeImageWithRetry(
  sourceId: string,
  page: PageDto,
  forceRefresh: boolean,
): Promise<ImageFileDto> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= IMAGE_FETCH_RETRIES; attempt += 1) {
    try {
      // Force a fresh download on the user's manual retry, and on any later
      // auto-retry attempt, so a corrupt cached file can't keep coming back.
      return await getEngine().fetchImage(sourceId, page, forceRefresh || attempt > 1);
    } catch (error) {
      lastError = error;
      if (attempt < IMAGE_FETCH_RETRIES) {
        await wait(250 * attempt);
      }
    }
  }
  throw lastError;
}

/**
 * Panel shown above the first page and below the last page of a chapter in
 * strip mode. Scrolling to the far end of it and releasing moves to that
 * chapter (see `onScrollEndDrag`); tapping does the same for anyone who'd
 * rather not scroll.
 */
function ChapterTransition({
  direction,
  from,
  to,
  ready,
  width,
  height,
  onPress,
}: {
  direction: 'prev' | 'next';
  from: ChapterDto;
  to?: ChapterDto;
  /** `to` is loaded and follows straight after (paged modes). */
  ready?: boolean;
  width: number;
  height: number;
  onPress: () => void;
}) {
  const next = direction === 'next';
  if (ready && to) {
    return (
      <Pressable onPress={onPress} style={[styles.transition, { width, height }]}>
        <Text style={styles.transitionLabel}>Finished</Text>
        <Text numberOfLines={2} style={styles.transitionHint}>
          {from.name}
        </Text>
        <View style={styles.transitionGap} />
        <Text style={styles.transitionLabel}>Next</Text>
        <Text numberOfLines={2} style={styles.transitionName}>
          {to.name}
        </Text>
      </Pressable>
    );
  }
  // No neighbour means the end of the series in that direction.
  if (!to) {
    return (
      <View style={[styles.transition, { width, height }]}>
        <Text style={styles.transitionLabel}>
          {next ? 'Last chapter' : 'First chapter'}
        </Text>
        <Text numberOfLines={2} style={styles.transitionHint}>
          {from.name}
        </Text>
      </View>
    );
  }
  return (
    <Pressable onPress={onPress} style={[styles.transition, { width, height }]}>
      <Icon name={next ? 'chevronDown' : 'chevronRight'} size={22} color="#6d6d6d" />
      <Text style={styles.transitionLabel}>
        {next ? 'Next chapter' : 'Previous chapter'}
      </Text>
      <Text numberOfLines={2} style={styles.transitionName}>
        {to.name}
      </Text>
      <Text style={styles.transitionHint}>Loading…</Text>
    </Pressable>
  );
}

/** How long to wait for a page's shape before rendering it with the placeholder. */
const MEASURE_TIMEOUT_MS = 4000;

/** Learns a page's shape before it's rendered. Falls back to the placeholder. */
async function measurePage(
  sourceId: string,
  series: string,
  chapterUrl: string,
  page: PageDto,
  offline: boolean,
): Promise<void> {
  const key = pageShapeKey(sourceId, chapterUrl, page.index);
  if (hasPageShape(key)) return;
  const image = offline
    ? getEngine().fetchDownloadedImage(
        sourceId,
        getDownloadedChapterUrl(sourceId, chapterUrl),
        page.index,
      )
    : getEngine().fetchImage(sourceId, page);
  const timeout = new Promise<null>(resolve => setTimeout(() => resolve(null), MEASURE_TIMEOUT_MS));
  try {
    const result = await Promise.race([image, timeout]);
    if (result) rememberPageShape(key, series, result.width, result.height);
  } catch {
    // Render with the placeholder; the page measures itself when it loads.
  }
}

/**
 * Image each page last resolved to, so a page that leaves the render window
 * and comes back shows straight away instead of queueing behind every other
 * page for a file it already has. Pages remount more than one might expect:
 * when a page above the reader grows, the list briefly lays out around the old
 * scroll offset until the corrected one arrives.
 */
const resolvedImages = new Map<string, ImageFileDto>();
const MAX_RESOLVED_IMAGES = 300;
/** Told when a page resolves, so the open page menu can pick its preview up. */
const resolvedListeners = new Set<() => void>();

function rememberImage(key: string, image: ImageFileDto) {
  resolvedImages.delete(key);
  resolvedImages.set(key, image);
  if (resolvedImages.size > MAX_RESOLVED_IMAGES) {
    const oldest = resolvedImages.keys().next().value;
    if (oldest !== undefined) resolvedImages.delete(oldest);
  }
  resolvedListeners.forEach(listener => listener());
}

/**
 * Re-renders the reader as pages resolve, but only while something is watching
 * (the page menu). Rendering the whole screen on every page load would be a
 * cost the reader's gestures can't afford.
 */
function useResolvedImagesTick(active: boolean): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const listener = () => setTick(tick => tick + 1);
    resolvedListeners.add(listener);
    return () => {
      resolvedListeners.delete(listener);
    };
  }, [active]);
}

/**
 * The page list's scroll view inside a Gesture Handler native gesture. It's a
 * component of its own so the ref the list attaches (for scrollToIndex and
 * friends) reaches the ScrollView rather than stopping at the detector.
 */
function GestureScrollView({
  gesture,
  ref,
  ...props
}: ScrollViewProps & {
  gesture: ReturnType<typeof Gesture.Native>;
  ref?: React.Ref<ScrollView>;
}) {
  return (
    <GestureDetector gesture={gesture}>
      <ScrollView ref={ref} {...props} />
    </GestureDetector>
  );
}

function ReaderPage({
  sourceId,
  series,
  chapterUrl,
  downloaded,
  page,
  width,
  screenHeight,
  stripHeight,
  onMeasured,
  layout,
  reloadToken,
  onRetry,
  onOpenWebView,
}: {
  sourceId: string;
  series: string;
  chapterUrl: string;
  downloaded: boolean;
  page: PageDto;
  width: number;
  screenHeight: number;
  /** This page's height in the strip, from the reader's layout model. */
  stripHeight: number;
  /** Called when this page's image shape is first known or changes. */
  onMeasured: () => void;
  layout: 'strip' | 'page';
  reloadToken: number;
  onRetry: () => void;
  onOpenWebView: () => void;
}) {
  const key = pageShapeKey(sourceId, chapterUrl, page.index);
  const [uri, setUri] = useState<string | null>(() => resolvedImages.get(key)?.uri ?? null);
  const [tiles, setTiles] = useState<ImageTileDto[]>(() => {
    const image = resolvedImages.get(key);
    return image ? sortTiles(image) : [];
  });
  const [loadError, setLoadError] = useState<string | null>(null);
  // Bumped when a remembered file turns out to be gone, to fetch it again.
  const [stale, setStale] = useState(0);
  const measured = useCallback(
    (w?: number, h?: number) => {
      if (rememberPageShape(key, series, w, h)) onMeasured();
    },
    [key, series, onMeasured],
  );
  const onImageError = useCallback(() => {
    if (!resolvedImages.delete(key)) return;
    setStale(n => n + 1);
  }, [key]);

  useEffect(() => {
    let cancelled = false;
    const known = reloadToken > 0 ? undefined : resolvedImages.get(key);
    if (known) {
      setUri(known.uri);
      setTiles(sortTiles(known));
      setLoadError(null);
      return;
    }
    setUri(null);
    setTiles([]);
    setLoadError(null);

    const request = downloaded
      ? getEngine().fetchDownloadedImage(
          sourceId,
          getDownloadedChapterUrl(sourceId, chapterUrl),
          page.index,
        )
      : enqueueNativeImageFetch(sourceId, page, reloadToken > 0);
    request
      .then(image => {
        if (!cancelled) {
          // Size the cell from the decoded dimensions in the same render that
          // shows the image, instead of one placeholder-sized frame later.
          measured(image.width, image.height);
          rememberImage(key, image);
          setUri(image.uri);
          setTiles(sortTiles(image));
        }
      })
      .catch(error => {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error));
      });

    return () => {
      cancelled = true;
    };
  }, [page, sourceId, chapterUrl, downloaded, reloadToken, measured, key, stale]);

  if (layout === 'page') {
    return (
      <View
        style={{ width, height: screenHeight, justifyContent: 'center', backgroundColor: '#000' }}
      >
        {uri ? (
          <Image
            source={{ uri }}
            style={{ width, height: screenHeight }}
            resizeMode="contain"
            resizeMethod="scale"
            onError={onImageError}
          />
        ) : loadError ? (
          <ReaderImageError message={loadError} onRetry={onRetry} onOpenWebView={onOpenWebView} />
        ) : (
          <ActivityIndicator color="#fff" />
        )}
      </View>
    );
  }

  if (tiles.length > 0) {
    // Split the model's height between the tiles so they add up to it exactly.
    const tilesHeight = tiles.reduce((sum, tile) => sum + tile.height, 0) || 1;
    return (
      <View style={{ width, height: stripHeight, backgroundColor: '#0a0a0a' }}>
        {tiles.map(tile => {
          const height = (stripHeight * tile.height) / tilesHeight;
          return (
            <Image
              key={`${page.index}:${tile.index}`}
              source={{ uri: tile.uri }}
              style={{ width, height }}
              resizeMode="stretch"
              resizeMethod="scale"
              onError={onImageError}
            />
          );
        })}
      </View>
    );
  }

  return (
    <View
      style={{ width, height: stripHeight, backgroundColor: '#0a0a0a', justifyContent: 'center' }}
    >
      {uri ? (
        <Image
          source={{ uri }}
          style={{ width, height: stripHeight }}
          resizeMode="contain"
          resizeMethod="scale"
          onLoad={e => {
            // The fetch already reported the full-size dimensions; this is
            // for results that came back without them.
            if (hasPageShape(key)) return;
            const { width: w, height: h } = e.nativeEvent.source;
            measured(w, h);
          }}
          onError={onImageError}
        />
      ) : loadError ? (
        <ReaderImageError message={loadError} onRetry={onRetry} onOpenWebView={onOpenWebView} />
      ) : (
        <ActivityIndicator color="#fff" />
      )}
    </View>
  );
}

function ReaderImageError({
  message,
  onRetry,
  onOpenWebView,
}: {
  message: string;
  onRetry: () => void;
  onOpenWebView: () => void;
}) {
  // Cloudflare blocks need a manual clearance, not a plain retry.
  const cloudflare = /cloudflare/i.test(message);
  return (
    <View style={styles.imageError}>
      <Icon name="refresh" size={24} color="rgba(255,255,255,0.55)" />
      <Text style={styles.imageErrorTitle}>Image failed to load</Text>
      <Text style={styles.imageErrorText}>{message}</Text>
      <View style={styles.imageErrorActions}>
        <Pressable
          onPress={onRetry}
          hitSlop={8}
          style={({ pressed }) => [styles.retryBtn, { opacity: pressed ? 0.8 : 1 }]}
        >
          <Icon name="refresh" size={15} color="#000" />
          <Text style={styles.retryBtnText}>Retry</Text>
        </Pressable>
        {cloudflare ? (
          <Pressable
            onPress={onOpenWebView}
            hitSlop={8}
            style={({ pressed }) => [styles.webBtn, { opacity: pressed ? 0.8 : 1 }]}
          >
            <Icon name="globe" size={15} color="#fff" />
            <Text style={styles.webBtnText}>Open in WebView</Text>
          </Pressable>
        ) : null}
      </View>
      {cloudflare ? (
        <Text style={styles.imageErrorHint}>
          Clear the check in the WebView, then Retry. If it stays blocked, go back and migrate
          this title to another source.
        </Text>
      ) : null}
    </View>
  );
}

function sortTiles(image: ImageFileDto): ImageTileDto[] {
  return [...(image.tiles ?? [])].sort((a, b) => a.index - b.index);
}

/**
 * What the menu's thumbnail draws. Sliced pages (very tall webtoon strips) use
 * their first tile: the whole file is what the reader splits precisely because
 * it can't be decoded in one piece at full size.
 */
function previewUriFor(image: ImageFileDto): string {
  return sortTiles(image)[0]?.uri ?? image.uri;
}

function ReaderSettingsSheet({
  visible,
  mode,
  keepScreenOn,
  onToggleKeepScreenOn,
  holdForMenu,
  onToggleHoldForMenu,
  onSelect,
  onClose,
}: {
  visible: boolean;
  mode: ReaderMode;
  keepScreenOn: boolean;
  onToggleKeepScreenOn: () => void;
  holdForMenu: boolean;
  onToggleHoldForMenu: () => void;
  onSelect: (m: ReaderMode) => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();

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
      <Text style={[theme.typography.heading, { color: theme.colors.text, marginBottom: 6 }]}>
        Reading mode
      </Text>
      {READER_MODES.map(opt => {
        const active = opt.mode === mode;
        return (
          <Pressable
            key={opt.mode}
            onPress={() => onSelect(opt.mode)}
            style={({ pressed }) => [
              styles.modeRow,
              { backgroundColor: pressed ? theme.colors.surface : 'transparent' },
            ]}
          >
            <View style={{ flex: 1 }}>
              <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
                {opt.label}
              </Text>
              <Text style={{ color: theme.colors.textMuted, fontSize: 12.5, marginTop: 2 }}>
                {opt.hint}
              </Text>
            </View>
            {active ? <Icon name="check" size={20} color={theme.colors.accent} /> : null}
          </Pressable>
        );
      })}

      <Text
        style={[
          theme.typography.heading,
          { color: theme.colors.text, marginTop: 18, marginBottom: 6 },
        ]}
      >
        Behaviour
      </Text>
      <ToggleRow
        label="Keep screen on"
        hint="Stop the display sleeping while the reader is open"
        value={keepScreenOn}
        onToggle={onToggleKeepScreenOn}
      />
      <ToggleRow
        label="Hold page for menu"
        hint="Off: open the page menu from the top bar instead"
        value={holdForMenu}
        onToggle={onToggleHoldForMenu}
      />
    </BottomSheet>
  );
}

function ToggleRow({
  label,
  hint,
  value,
  onToggle,
}: {
  label: string;
  hint: string;
  value: boolean;
  onToggle: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onToggle}
      style={({ pressed }) => [
        styles.modeRow,
        { backgroundColor: pressed ? theme.colors.surface : 'transparent' },
      ]}
    >
      <View style={styles.toggleBody}>
        <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>{label}</Text>
        <Text style={[styles.toggleHint, { color: theme.colors.textMuted }]}>{hint}</Text>
      </View>
      <View
        style={[
          styles.toggle,
          value ? styles.toggleOn : styles.toggleOff,
          {
            backgroundColor: value ? theme.colors.accent : theme.colors.surface,
            borderColor: value ? theme.colors.accent : theme.colors.border,
          },
        ]}
      >
        <View
          style={[
            styles.toggleKnob,
            { backgroundColor: value ? theme.colors.onAccent : theme.colors.textFaint },
          ]}
        />
      </View>
    </Pressable>
  );
}

function ReaderMenuSheet({
  visible,
  downloadStatus,
  previewUri,
  pageNumber,
  pageCount,
  chapterName,
  onPrevPage,
  onNextPage,
  onReload,
  onSave,
  onShare,
  onUseAsCover,
  onDownload,
  onClose,
}: {
  visible: boolean;
  downloadStatus?: DownloadStatus;
  previewUri: string | null;
  /** 1-based, 0 when the menu's item isn't a page. */
  pageNumber: number;
  pageCount: number;
  chapterName: string;
  /** Absent when there is no loaded page that way. */
  onPrevPage?: () => void;
  onNextPage?: () => void;
  onReload: () => void;
  onSave: () => void;
  onShare: () => void;
  onUseAsCover: () => void;
  onDownload: () => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();

  const downloading = downloadStatus === 'downloading' || downloadStatus === 'queued';
  const downloadLabel =
    downloadStatus === 'done'
      ? 'Chapter downloaded'
      : downloading
        ? 'Downloading chapter\u2026'
        : 'Download chapter';
  const downloadHint =
    downloadStatus === 'done'
      ? 'Saved for offline reading'
      : downloadStatus === 'error'
        ? 'Last attempt failed, tap to retry'
        : 'Save every page for offline reading';

  const items: {
    key: string;
    icon: IconName;
    label: string;
    hint: string;
    onPress: () => void;
    disabled?: boolean;
  }[] = [
    {
      key: 'reload',
      icon: 'refresh',
      label: 'Reload page',
      hint: 'Fetch this page again if it looks broken',
      onPress: onReload,
    },
    {
      key: 'save',
      icon: 'image',
      label: 'Save page to gallery',
      hint: 'Save this page as an image',
      onPress: onSave,
    },
    {
      key: 'share',
      icon: 'share',
      label: 'Share page',
      hint: 'Send this page to another app',
      onPress: onShare,
    },
    {
      key: 'cover',
      icon: 'image',
      label: 'Use as cover',
      hint: 'Set this page as the title’s cover art',
      onPress: onUseAsCover,
    },
    {
      key: 'download',
      icon: 'download',
      label: downloadLabel,
      hint: downloadHint,
      onPress: onDownload,
      disabled: downloadStatus === 'done' || downloading,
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
      <Text style={[theme.typography.heading, { color: theme.colors.text, marginBottom: 6 }]}>
        Page options
      </Text>
      {pageNumber > 0 ? (
        <View
          style={[
            styles.menuPreview,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
          ]}
        >
          <View style={styles.menuPreviewThumb}>
            {previewUri ? (
              <Image source={{ uri: previewUri }} style={styles.menuPreviewImage} resizeMode="cover" />
            ) : (
              <ActivityIndicator size="small" color={theme.colors.textMuted} />
            )}
          </View>
          <View style={styles.menuPreviewBody}>
            <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
              {pageCount > 0 ? `Page ${pageNumber} of ${pageCount}` : `Page ${pageNumber}`}
            </Text>
            <Text
              numberOfLines={2}
              style={[styles.menuPreviewChapter, { color: theme.colors.textMuted }]}
            >
              {chapterName}
            </Text>
          </View>
          <Pressable
            onPress={onPrevPage}
            disabled={!onPrevPage}
            hitSlop={6}
            accessibilityLabel="Previous page"
            style={[
              styles.menuPreviewStep,
              { borderColor: theme.colors.border },
              !onPrevPage && styles.menuPreviewStepOff,
            ]}
          >
            <Icon name="back" size={18} color={theme.colors.text} />
          </Pressable>
          <Pressable
            onPress={onNextPage}
            disabled={!onNextPage}
            hitSlop={6}
            accessibilityLabel="Next page"
            style={[
              styles.menuPreviewStep,
              { borderColor: theme.colors.border },
              !onNextPage && styles.menuPreviewStepOff,
            ]}
          >
            <Icon name="arrowRight" size={18} color={theme.colors.text} />
          </Pressable>
        </View>
      ) : null}
      {items.map(item => (
        <Pressable
          key={item.key}
          onPress={item.onPress}
          disabled={item.disabled}
          style={({ pressed }) => [
            styles.modeRow,
            {
              backgroundColor: pressed ? theme.colors.surface : 'transparent',
              opacity: item.disabled ? 0.45 : 1,
            },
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

const styles = StyleSheet.create({
  zoomLayer: {
    flex: 1,
    overflow: 'hidden',
  },
  toggle: {
    width: 44,
    height: 26,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 3,
    justifyContent: 'center',
  },
  toggleKnob: {
    width: 20,
    height: 20,
    borderRadius: 10,
  },
  transition: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 32,
    backgroundColor: '#000',
  },
  transitionLabel: {
    color: '#8a8a8a',
    fontSize: 11.5,
    fontWeight: '800',
    letterSpacing: 1.1,
    textTransform: 'uppercase',
  },
  transitionName: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'center',
  },
  transitionHint: {
    color: '#6d6d6d',
    fontSize: 12,
    marginTop: 2,
  },
  transitionGap: {
    height: 22,
  },
  center: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 40,
  },
  errorText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
    marginTop: 14,
  },
  errorSub: {
    color: 'rgba(255,255,255,0.6)',
    fontSize: 13,
    textAlign: 'center',
    marginTop: 6,
  },
  imageError: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  imageErrorTitle: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'center',
  },
  imageErrorText: {
    color: 'rgba(255,255,255,0.62)',
    fontSize: 12,
    lineHeight: 17,
    marginTop: 8,
    textAlign: 'center',
  },
  imageErrorActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    marginTop: 16,
    flexWrap: 'wrap',
  },
  imageErrorHint: {
    color: 'rgba(255,255,255,0.45)',
    fontSize: 11.5,
    lineHeight: 16,
    marginTop: 14,
    textAlign: 'center',
  },
  retryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginTop: 16,
    paddingHorizontal: 18,
    height: 40,
    borderRadius: 12,
    backgroundColor: '#fff',
  },
  retryBtnText: {
    color: '#000',
    fontSize: 14,
    fontWeight: '700',
  },
  webBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginTop: 16,
    paddingHorizontal: 18,
    height: 40,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.4)',
  },
  webBtnText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    gap: 12,
    backgroundColor: 'rgba(8,8,10,0.92)',
  },
  chapterTitle: {
    flex: 1,
    textAlign: 'center',
    color: '#fff',
    fontSize: 15,
    fontWeight: '600',
  },
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 18,
  },
  bottomBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    paddingTop: 14,
    paddingHorizontal: 18,
    backgroundColor: 'rgba(8,8,10,0.92)',
  },
  bottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 14,
  },
  modePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
  },
  modePillText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '600',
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
  modeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 8,
    borderRadius: 10,
  },
  menuPreview: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 10,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 8,
  },
  menuPreviewThumb: {
    width: 54,
    height: 72,
    borderRadius: 8,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#0a0a0a',
  },
  menuPreviewImage: {
    width: '100%',
    height: '100%',
  },
  menuPreviewStep: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuPreviewStepOff: {
    opacity: 0.3,
  },
  toggleBody: {
    flex: 1,
  },
  toggleHint: {
    fontSize: 12.5,
    marginTop: 2,
  },
  toggleOn: {
    alignItems: 'flex-end',
  },
  toggleOff: {
    alignItems: 'flex-start',
  },
  menuPreviewBody: {
    flex: 1,
  },
  menuPreviewChapter: {
    fontSize: 12.5,
    marginTop: 3,
  },
});
