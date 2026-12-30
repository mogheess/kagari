import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  Animated,
  FlatList,
  ScrollView,
  Pressable,
  StyleSheet,
  Modal,
  RefreshControl,
  useWindowDimensions,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useTheme, useScreenCanvas } from '../theme/ThemeProvider';
import { Cover, COVER_ASPECT_RATIO } from '../components/Cover';
import { RemoteImage } from '../components/RemoteImage';
import { Icon } from '../components/Icon';
import { CollectionCard } from '../components/CollectionCard';
import { SwipeTabs } from '../components/SwipeTabs';
import { LibrarySortSheet } from '../components/LibrarySortSheet';
import {
  useFavorites,
  favoriteToManga,
  favoriteKey,
  reloadFavorites,
} from '../library/favorites';
import { useCategories } from '../library/categories';
import { downloadTitleKey, useDownloadCounts, useQueueCounts } from '../library/downloads';
import {
  libraryAuthorOf,
  reorderKeys,
  reorderSubsetOrder,
  setCustomLibraryOrder,
  sortLibraryFavorites,
  useLibrarySort,
} from '../library/librarySort';
import { withAlpha } from '../utils/color';
import {
  useLibraryCollections,
  useLibraryViewMode,
  setLibraryViewMode,
  useShowAllCollection,
  type LibraryCollection,
  type LibraryCollections,
} from '../library/collections';
import {
  useCollectionCovers,
  setCollectionCover,
  clearCollectionCover,
} from '../library/collectionCovers';
import { mangaCoverKey, useMangaCovers } from '../library/mangaCovers';
import type { RootStackParamList } from '../navigation/types';
import type { MangaDto } from '../engine/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;

const TAB_BAR_SPACE = 110;
const ALL = '__all__';
const UNCATEGORIZED = '__uncat__';
const DOWNLOADED = '__downloaded__';
const GRID_GAP = 12;
const GRID_GAP_Y = 16;
const LONG_PRESS_DRAG_MS = 350;
const PRESS_GUARD_MS = 250;

interface DragPoint {
  x: number;
  y: number;
  absoluteX: number;
  absoluteY: number;
}

interface DragTranslation {
  translationX: number;
  translationY: number;
}

interface DragSession {
  key: string;
  index: number;
  baseLeft: number;
  baseTop: number;
}

export function LibraryScreen() {
  const theme = useTheme();
  const canvas = useScreenCanvas();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<Nav>();
  const { width } = useWindowDimensions();

  const favorites = useFavorites();
  const categories = useCategories();
  const viewMode = useLibraryViewMode();
  const collections = useLibraryCollections();
  const covers = useCollectionCovers();
  const showAll = useShowAllCollection();
  // Keep "All" visible while there are no categories so the library is never
  // empty; otherwise honour the user's preference.
  const includeAll = showAll || categories.length === 0;

  const sortState = useLibrarySort();
  const [openId, setOpenId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string>(ALL);
  const [refreshing, setRefreshing] = useState(false);
  const [coverPickerFor, setCoverPickerFor] = useState<LibraryCollection | null>(null);
  const [sortOpen, setSortOpen] = useState(false);

  // Downloads live with their titles here, as in Mihon: a badge on each cover
  // and a "Downloaded" collection, rather than a screen of their own.
  const downloadCounts = useDownloadCounts();
  const queue = useQueueCounts();
  const downloaded = useMemo<LibraryCollection | null>(() => {
    const items = favorites.filter(f => downloadCounts.has(downloadTitleKey(f.sourceId, f.url)));
    return items.length > 0 ? { id: 'downloaded', label: 'Downloaded', kind: 'downloaded', items } : null;
  }, [favorites, downloadCounts]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await reloadFavorites();
    setRefreshing(false);
  }, []);

  const sidePad = theme.spacing.lg;
  const openManga = useCallback(
    (m: MangaDto) =>
      navigation.navigate('MangaDetail', { sourceId: m.sourceId, mangaUrl: m.url, preview: m }),
    [navigation],
  );

  // Sorting belongs to the normal library grid, separate from the folder view.
  const showSort = viewMode === 'shelf';
  const showAuthor = showSort && sortState.mode === 'author';

  // --- Cover grid sizing (3 columns) ---
  const gridGap = GRID_GAP;
  const cols = 3;
  const coverWidth = Math.floor((width - sidePad * 2 - gridGap * (cols - 1)) / cols);
  const coverHeight = Math.round(coverWidth * COVER_ASPECT_RATIO);
  const authorLineHeight = showAuthor ? 15 : 0;
  const itemHeight = coverHeight + 6 + theme.typography.caption.lineHeight + authorLineHeight;

  const refreshControl = (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={onRefresh}
      tintColor={theme.colors.accent}
      colors={[theme.colors.accent]}
      progressBackgroundColor={theme.colors.surface}
    />
  );

  const hasUncategorized = favorites.some(f => f.categoryIds.length === 0);
  const chips: { id: string; label: string }[] = [];
  if (includeAll) chips.push({ id: ALL, label: 'All' });
  for (const c of categories) chips.push({ id: c.id, label: c.name });
  if (hasUncategorized && categories.length > 0) chips.push({ id: UNCATEGORIZED, label: 'Uncategorized' });
  if (downloaded) chips.push({ id: DOWNLOADED, label: 'Downloaded' });

  const activeId = chips.some(c => c.id === selected) ? selected : chips[0]?.id ?? ALL;
  const selIdx = Math.max(0, chips.findIndex(c => c.id === activeId));
  const shelfList = useMemo(() => {
    if (activeId === ALL) return favorites;
    if (activeId === UNCATEGORIZED) return favorites.filter(f => f.categoryIds.length === 0);
    if (activeId === DOWNLOADED) return downloaded?.items ?? [];
    return favorites.filter(f => f.categoryIds.includes(activeId));
  }, [activeId, favorites, downloaded]);
  const sortedShelfList = useMemo(
    () => sortLibraryFavorites(shelfList, sortState),
    [shelfList, sortState],
  );
  const fullSortedList = useMemo(
    () => sortLibraryFavorites(favorites, sortState),
    [favorites, sortState],
  );
  const visible = useMemo(() => sortedShelfList.map(favoriteToManga), [sortedShelfList]);

  const renderCover = useCallback(
    ({ item }: { item: MangaDto }) => (
      <Cover
        manga={item}
        width={coverWidth}
        downloaded={downloadCounts.get(downloadTitleKey(item.sourceId, item.url))}
        onPress={() => openManga(item)}
      />
    ),
    [coverWidth, openManga, downloadCounts],
  );

  const [dragSession, setDragSession] = useState<DragSession | null>(null);
  const [dragTarget, setDragTarget] = useState<number | null>(null);
  const dragOffset = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;
  const dragSessionRef = useRef<DragSession | null>(null);
  const dragTargetRef = useRef<number | null>(null);
  const visibleKeysRef = useRef<string[]>([]);
  const fullDisplayKeysRef = useRef<string[]>([]);
  const visibleCountRef = useRef(0);
  const rootRef = useRef<View>(null);
  const rootOrigin = useRef({ x: 0, y: 0 });
  const lastDragEndAt = useRef(0);

  visibleKeysRef.current = visible.map(m => favoriteKey(m.sourceId, m.url));
  fullDisplayKeysRef.current = fullSortedList.map(m => favoriteKey(m.sourceId, m.url));
  visibleCountRef.current = visible.length;
  const dragEnabled = showSort && sortState.mode === 'custom' && visible.length > 1;

  const measureRoot = useCallback(() => {
    rootRef.current?.measureInWindow((x, y) => {
      rootOrigin.current = { x, y };
    });
  }, []);

  const handleDragStart = useCallback(
    (index: number, key: string, point: DragPoint) => {
      const baseLeft = point.absoluteX - point.x - rootOrigin.current.x;
      const baseTop = point.absoluteY - point.y - rootOrigin.current.y;
      dragOffset.setValue({ x: 0, y: 0 });
      const session: DragSession = { key, index, baseLeft, baseTop };
      dragSessionRef.current = session;
      dragTargetRef.current = index;
      setDragTarget(index);
      setDragSession(session);
    },
    [dragOffset],
  );

  const handleDragMove = useCallback(
    (index: number, translation: DragTranslation) => {
      if (!dragSessionRef.current) return;
      dragOffset.setValue({ x: translation.translationX, y: translation.translationY });
      const startRow = Math.floor(index / cols);
      const startCol = index % cols;
      const nextCol = Math.min(
        cols - 1,
        Math.max(0, Math.round(startCol + translation.translationX / (coverWidth + gridGap))),
      );
      const nextRow = Math.max(
        0,
        Math.round(startRow + translation.translationY / (itemHeight + GRID_GAP_Y)),
      );
      const count = visibleCountRef.current;
      const next = count > 0 ? Math.min(count - 1, nextRow * cols + nextCol) : index;
      if (next !== dragTargetRef.current) {
        dragTargetRef.current = next;
        setDragTarget(next);
      }
    },
    [cols, coverWidth, gridGap, itemHeight, dragOffset],
  );

  const finishDrag = useCallback((commit: boolean) => {
    const session = dragSessionRef.current;
    if (!session) return;
    const to = dragTargetRef.current;
    dragSessionRef.current = null;
    dragTargetRef.current = null;
    setDragSession(null);
    setDragTarget(null);
    // A tap never opens a drag session, so only real drags suppress the tap.
    lastDragEndAt.current = Date.now();
    if (!commit || to == null || to === session.index) return;
    const before = visibleKeysRef.current;
    const after = reorderKeys(before, session.index, to);
    setCustomLibraryOrder(reorderSubsetOrder(fullDisplayKeysRef.current, before, after));
  }, []);

  const handleDragEnd = useCallback(() => finishDrag(true), [finishDrag]);
  const handleDragCancel = useCallback(() => finishDrag(false), [finishDrag]);

  useEffect(() => {
    if (sortState.mode === 'custom' && showSort) return;
    if (!dragSessionRef.current) return;
    dragSessionRef.current = null;
    dragTargetRef.current = null;
    setDragSession(null);
    setDragTarget(null);
  }, [sortState.mode, showSort]);

  const dragManga = useMemo(
    () =>
      dragSession
        ? visible.find(m => favoriteKey(m.sourceId, m.url) === dragSession.key)
        : undefined,
    [dragSession, visible],
  );

  const renderShelfCover = useCallback(
    ({ item, index }: { item: MangaDto; index: number }) => {
      const key = favoriteKey(item.sourceId, item.url);
      const dragging = dragSession?.key === key;
      const target = dragSession != null && dragTarget === index && !dragging;
      return (
        <SortableLibraryCover
          manga={item}
          index={index}
          width={coverWidth}
          height={itemHeight}
          subtitle={showAuthor ? libraryAuthorOf(item) || undefined : undefined}
          downloaded={downloadCounts.get(downloadTitleKey(item.sourceId, item.url))}
          dragEnabled={dragEnabled}
          dragging={dragging}
          target={target}
          onPress={() => {
            if (Date.now() - lastDragEndAt.current < PRESS_GUARD_MS) return;
            openManga(item);
          }}
          onDragStart={handleDragStart}
          onDragMove={handleDragMove}
          onDragEnd={handleDragEnd}
          onDragCancel={handleDragCancel}
        />
      );
    },
    [
      coverWidth,
      itemHeight,
      showAuthor,
      downloadCounts,
      dragEnabled,
      dragSession,
      dragTarget,
      openManga,
      handleDragStart,
      handleDragMove,
      handleDragEnd,
      handleDragCancel,
    ],
  );

  // --- Empty library: one premium empty state regardless of mode ---
  if (favorites.length === 0) {
    return (
      <View style={{ flex: 1, backgroundColor: canvas }}>
        <View style={{ paddingTop: insets.top + 8, paddingBottom: 12 }}>
          <View style={[styles.header, { paddingHorizontal: sidePad }]}>
            <Text style={[theme.typography.title, { color: theme.colors.text }]}>Library</Text>
          </View>
        </View>
        <LibraryEmpty />
      </View>
    );
  }

  // --- Opened folder: filtered cover grid with a back affordance ---
  const opened = openId
    ? openId === 'downloaded'
      ? downloaded ?? undefined
      : findCollection(collections, openId)
    : undefined;
  if (openId && opened) {
    const items = opened.items.map(favoriteToManga);
    return (
      <View style={{ flex: 1, backgroundColor: canvas }}>
        <View style={{ paddingTop: insets.top + 8, paddingBottom: 12 }}>
          <View style={[styles.header, { paddingHorizontal: sidePad }]}>
            <Pressable hitSlop={10} onPress={() => setOpenId(null)} style={styles.backRow}>
              <Icon name="back" size={22} color={theme.colors.text} />
              <Text style={[theme.typography.title, { color: theme.colors.text }]} numberOfLines={1}>
                {opened.label}
              </Text>
            </Pressable>
            <Text style={{ color: theme.colors.textFaint, fontSize: 13 }}>
              {opened.items.length}
            </Text>
          </View>
        </View>
        <FlatList
          data={items}
          numColumns={cols}
          style={{ flex: 1 }}
          keyExtractor={(m, i) => `${m.sourceId}:${m.url}:${i}`}
          showsVerticalScrollIndicator={false}
          windowSize={7}
          initialNumToRender={9}
          maxToRenderPerBatch={9}
          removeClippedSubviews
          columnWrapperStyle={{ paddingHorizontal: sidePad, gap: gridGap }}
          contentContainerStyle={{ paddingTop: 4, paddingBottom: TAB_BAR_SPACE, gap: 16 }}
          refreshControl={refreshControl}
          renderItem={renderCover}
          ListEmptyComponent={<FolderEmpty />}
        />
      </View>
    );
  }

  // --- Default header (shared by folders + shelf) ---
  const header = (
    <View style={{ paddingTop: insets.top + 8, paddingBottom: 12 }}>
      <View style={[styles.header, { paddingHorizontal: sidePad }]}>
        <Text
          numberOfLines={1}
          style={[theme.typography.title, styles.headerTitle, { color: theme.colors.text }]}
        >
          Library
        </Text>
        <View style={styles.headerActions}>
          {queue.active > 0 || queue.failed > 0 ? (
            <Pressable
              hitSlop={8}
              onPress={() => navigation.navigate('DownloadQueue')}
              accessibilityLabel={
                queue.active > 0 ? `${queue.active} chapters downloading` : `${queue.failed} downloads failed`
              }
              style={[
                styles.queuePill,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: queue.active > 0 ? theme.colors.accent : theme.colors.danger,
                },
              ]}
            >
              <Icon
                name="download"
                size={14}
                color={queue.active > 0 ? theme.colors.accent : theme.colors.danger}
              />
              <Text
                style={[
                  styles.queueCount,
                  { color: queue.active > 0 ? theme.colors.accent : theme.colors.danger },
                ]}
              >
                {queue.active > 0 ? queue.active : queue.failed}
              </Text>
            </Pressable>
          ) : null}
          {showSort ? (
            <Pressable
              hitSlop={8}
              onPress={() => setSortOpen(true)}
              accessibilityLabel="Sort library"
              style={[
                styles.sortButton,
                { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
              ]}
            >
              <Icon name="sort" size={17} color={theme.colors.text} />
            </Pressable>
          ) : null}
          <View style={[styles.viewSeg, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
            <ViewToggle active={viewMode === 'folders'} icon="grid" onPress={() => setLibraryViewMode('folders')} />
            <ViewToggle active={viewMode === 'shelf'} icon="library" onPress={() => setLibraryViewMode('shelf')} />
          </View>
          <Pressable hitSlop={10} onPress={() => navigation.navigate('Categories')}>
            <Icon name="settings" size={21} color={theme.colors.text} />
          </Pressable>
        </View>
      </View>
    </View>
  );

  // --- Folders view ---
  if (viewMode === 'folders') {
    const cardGap = 12;
    const cardWidth = Math.floor((width - sidePad * 2 - cardGap) / 2);
    return (
      <View style={{ flex: 1, backgroundColor: canvas }}>
        {header}
        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{
            paddingHorizontal: sidePad,
            paddingTop: 4,
            paddingBottom: TAB_BAR_SPACE,
          }}
          refreshControl={refreshControl}
        >
          <SectionLabel text="COLLECTIONS" />
          <View style={[styles.wrap, { gap: cardGap }]}>
            {includeAll ? (
              <CollectionCard
                label="All"
                items={collections.all.items}
                width={cardWidth}
                coverUri={covers.all}
                onPress={() => setOpenId('all')}
                onLongPress={() => setCoverPickerFor(collections.all)}
              />
            ) : null}
            {downloaded ? (
              <CollectionCard
                label={downloaded.label}
                items={downloaded.items}
                width={cardWidth}
                coverUri={covers.downloaded}
                onPress={() => setOpenId('downloaded')}
                onLongPress={() => setCoverPickerFor(downloaded)}
              />
            ) : null}
            {collections.manual.map(c => (
              <CollectionCard
                key={c.id}
                label={c.label}
                items={c.items}
                width={cardWidth}
                coverUri={covers[c.id]}
                onPress={() => setOpenId(c.id)}
                onLongPress={() => setCoverPickerFor(c)}
              />
            ))}
          </View>
        </ScrollView>
        <CoverPicker collection={coverPickerFor} onClose={() => setCoverPickerFor(null)} />
      </View>
    );
  }

  // --- Shelf view (flat grid with category chips) ---
  return (
    <View
      ref={rootRef}
      onLayout={measureRoot}
      style={{ flex: 1, backgroundColor: canvas }}
    >
      {header}
      {chips.length > 1 ? (
        <FlatList
          horizontal
          showsHorizontalScrollIndicator={false}
          data={chips}
          keyExtractor={c => c.id}
          style={{ flexGrow: 0, marginBottom: 12 }}
          contentContainerStyle={{ paddingHorizontal: sidePad, gap: 8 }}
          renderItem={({ item }) => {
            const active = item.id === activeId;
            return (
              <Pressable
                onPress={() => setSelected(item.id)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: active ? theme.colors.accent : theme.colors.surface,
                    borderColor: active ? theme.colors.accent : theme.colors.border,
                  },
                ]}
              >
                <Text
                  style={{
                    color: active ? theme.colors.onAccent : theme.colors.textMuted,
                    fontWeight: '600',
                    fontSize: 13,
                  }}
                >
                  {item.label}
                </Text>
              </Pressable>
            );
          }}
        />
      ) : null}

      <SwipeTabs
        index={selIdx}
        count={Math.max(1, chips.length)}
        onIndexChange={i => setSelected(chips[i]?.id ?? ALL)}
      >
        <FlatList
          data={visible}
          numColumns={cols}
          style={{ flex: 1 }}
          keyExtractor={(m, i) => `${m.sourceId}:${m.url}:${i}`}
          showsVerticalScrollIndicator={false}
          windowSize={7}
          initialNumToRender={9}
          maxToRenderPerBatch={9}
          removeClippedSubviews
          columnWrapperStyle={{ paddingHorizontal: sidePad, gap: gridGap }}
          contentContainerStyle={{ paddingTop: 4, paddingBottom: TAB_BAR_SPACE, gap: 16 }}
          refreshControl={refreshControl}
          ListEmptyComponent={<FolderEmpty categoryView={activeId !== ALL} />}
          renderItem={renderShelfCover}
          extraData={`${dragSession?.key ?? ''}:${dragTarget ?? ''}:${dragEnabled}:${showAuthor}`}
        />
      </SwipeTabs>

      {dragSession && dragManga ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.dragOverlay,
            theme.elevation.overlay,
            {
              left: dragSession.baseLeft,
              top: dragSession.baseTop,
              width: coverWidth,
              transform: [
                ...dragOffset.getTranslateTransform(),
                { scale: 1.04 },
              ],
            },
          ]}
        >
          <Cover
            manga={dragManga}
            width={coverWidth}
            subtitle={showAuthor ? libraryAuthorOf(dragManga) || undefined : undefined}
            downloaded={downloadCounts.get(
              downloadTitleKey(dragManga.sourceId, dragManga.url),
            )}
          />
        </Animated.View>
      ) : null}

      <LibrarySortSheet visible={sortOpen} onClose={() => setSortOpen(false)} />
    </View>
  );
}

interface SortableLibraryCoverProps {
  manga: MangaDto;
  index: number;
  width: number;
  height: number;
  subtitle?: string;
  downloaded?: number;
  dragEnabled: boolean;
  dragging: boolean;
  target: boolean;
  onPress: () => void;
  onDragStart: (index: number, key: string, point: DragPoint) => void;
  onDragMove: (index: number, translation: DragTranslation) => void;
  onDragEnd: () => void;
  onDragCancel: () => void;
}

function SortableLibraryCover({
  manga,
  index,
  width,
  height,
  subtitle,
  downloaded,
  dragEnabled,
  dragging,
  target,
  onPress,
  onDragStart,
  onDragMove,
  onDragEnd,
  onDragCancel,
}: SortableLibraryCoverProps) {
  const theme = useTheme();
  const key = favoriteKey(manga.sourceId, manga.url);
  // Gesture callbacks read through a ref so re-rendering the grid mid-drag
  // doesn't rebuild the active gesture handler.
  const handlers = useRef({
    key,
    index,
    onDragStart,
    onDragMove,
    onDragEnd,
    onDragCancel,
  });
  handlers.current = { key, index, onDragStart, onDragMove, onDragEnd, onDragCancel };

  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(dragEnabled)
        .activateAfterLongPress(LONG_PRESS_DRAG_MS)
        .runOnJS(true)
        .onStart(e => {
          const h = handlers.current;
          h.onDragStart(h.index, h.key, {
            x: e.x,
            y: e.y,
            absoluteX: e.absoluteX,
            absoluteY: e.absoluteY,
          });
        })
        .onUpdate(e => {
          handlers.current.onDragMove(handlers.current.index, {
            translationX: e.translationX,
            translationY: e.translationY,
          });
        })
        .onEnd(() => {
          handlers.current.onDragEnd();
        })
        .onFinalize((_e, success) => {
          if (!success) handlers.current.onDragCancel();
        }),
    [dragEnabled],
  );

  const body = (
    <View style={[styles.sortableItem, { width, height }, dragging && styles.draggingItem]}>
      <Cover
        manga={manga}
        width={width}
        subtitle={subtitle}
        downloaded={downloaded}
        onPress={onPress}
      />
      {target ? (
        <View
          pointerEvents="none"
          style={[
            styles.dropTarget,
            {
              width,
              height: Math.round(width * COVER_ASPECT_RATIO),
              borderColor: theme.colors.accent,
              backgroundColor: withAlpha(theme.colors.accent, 0.14),
              borderRadius: theme.radius.md,
            },
          ]}
        />
      ) : null}
    </View>
  );

  if (!dragEnabled) return body;
  return <GestureDetector gesture={gesture}>{body}</GestureDetector>;
}

function findCollection(c: LibraryCollections, id: string): LibraryCollection | undefined {
  if (id === 'all') return c.all;
  return c.manual.find(x => x.id === id);
}

/** Bottom sheet to pick a folder's cover from the artwork of its titles. */
function CoverPicker({
  collection,
  onClose,
}: {
  collection: LibraryCollection | null;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const customCovers = useMangaCovers();

  const seenArt = new Set<string>();
  const art: { uri: string; sourceId: string }[] = [];
  for (const i of collection?.items ?? []) {
    const uri = customCovers[mangaCoverKey(i.sourceId, i.url)] ?? i.thumbnailUrl;
    if (uri && !seenArt.has(uri)) {
      seenArt.add(uri);
      art.push({ uri, sourceId: i.sourceId });
    }
  }
  const cols = 3;
  const gap = 12;
  const pad = theme.spacing.lg;
  const tile = Math.floor((width - pad * 2 - gap * (cols - 1)) / cols);

  return (
    <Modal
      visible={collection != null}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable style={styles.coverBackdrop} onPress={onClose} />
      <View
        style={[
          styles.coverSheet,
          { backgroundColor: theme.colors.surface, paddingBottom: insets.bottom + 16 },
        ]}
      >
        <View style={styles.coverHeader}>
          <Text
            style={[theme.typography.heading, { color: theme.colors.text, flex: 1 }]}
            numberOfLines={1}
          >
            Cover for {collection?.label}
          </Text>
          <Pressable hitSlop={10} onPress={onClose}>
            <Icon name="close" size={22} color={theme.colors.textMuted} />
          </Pressable>
        </View>
        <Text style={{ color: theme.colors.textMuted, fontSize: 13, marginBottom: 14 }}>
          Pick a title's artwork to represent this folder.
        </Text>
        <FlatList
          data={art}
          numColumns={cols}
          keyExtractor={(item, i) => `${item.uri}:${i}`}
          columnWrapperStyle={{ gap }}
          contentContainerStyle={{ gap }}
          style={{ maxHeight: Math.round(tile * 1.4) * 2 + gap + 4 }}
          showsVerticalScrollIndicator={false}
          renderItem={({ item }) => (
            <Pressable
              onPress={() => {
                if (collection) setCollectionCover(collection.id, item.uri);
                onClose();
              }}
            >
              <RemoteImage
                uri={item.uri}
                sourceId={item.sourceId}
                style={{ width: tile, height: Math.round(tile * 1.4), borderRadius: 10 }}
                resizeMode="cover"
              />
            </Pressable>
          )}
          ListEmptyComponent={
            <Text style={{ color: theme.colors.textFaint, fontSize: 13 }}>
              No artwork available in this folder yet.
            </Text>
          }
        />
        <Pressable
          onPress={() => {
            if (collection) clearCollectionCover(collection.id);
            onClose();
          }}
          style={[styles.coverReset, { borderColor: theme.colors.border }]}
        >
          <Text style={{ color: theme.colors.text, fontWeight: '600' }}>Reset to default</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

function ViewToggle({ active, icon, onPress }: { active: boolean; icon: 'grid' | 'library'; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onPress}
      style={[styles.viewSegItem, active && { backgroundColor: theme.colors.accent }]}
    >
      <Icon name={icon} size={15} color={active ? theme.colors.onAccent : theme.colors.textMuted} />
    </Pressable>
  );
}

function SectionLabel({ text, style }: { text: string; style?: object }) {
  const theme = useTheme();
  return (
    <Text style={[styles.sectionLabel, { color: theme.colors.textFaint }, style]}>{text}</Text>
  );
}

function LibraryEmpty() {
  const theme = useTheme();
  return (
    <View style={styles.empty}>
      <View style={[styles.emptyIcon, { backgroundColor: theme.colors.elevated, borderColor: theme.colors.border }]}>
        <Icon name="bookmark" size={30} color={theme.colors.accent} />
      </View>
      <Text style={[theme.typography.heading, { color: theme.colors.text, marginTop: 18 }]}>
        No saved manga yet
      </Text>
      <Text
        style={{
          color: theme.colors.textMuted,
          fontSize: 13.5,
          lineHeight: 20,
          textAlign: 'center',
          marginTop: 8,
          maxWidth: 300,
        }}
      >
        Tap the bookmark on any manga to add it here, then group titles into folders.
      </Text>
    </View>
  );
}

function FolderEmpty({ categoryView }: { categoryView?: boolean }) {
  const theme = useTheme();
  return (
    <View style={styles.empty}>
      <View style={[styles.emptyIcon, { backgroundColor: theme.colors.elevated, borderColor: theme.colors.border }]}>
        <Icon name="bookmark" size={30} color={theme.colors.accent} />
      </View>
      <Text style={[theme.typography.heading, { color: theme.colors.text, marginTop: 18 }]}>
        Nothing here yet
      </Text>
      <Text
        style={{
          color: theme.colors.textMuted,
          fontSize: 13.5,
          lineHeight: 20,
          textAlign: 'center',
          marginTop: 8,
          maxWidth: 300,
        }}
      >
        {categoryView
          ? 'Assign manga to this category from their detail page.'
          : 'Titles you add to this collection will show up here.'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerTitle: {
    flex: 1,
    marginRight: 8,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  sortButton: {
    width: 34,
    height: 34,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dropTarget: {
    position: 'absolute',
    top: 0,
    left: 0,
    borderWidth: 2,
  },
  dragOverlay: {
    position: 'absolute',
    zIndex: 30,
  },
  sortableItem: {
    overflow: 'visible',
  },
  draggingItem: {
    opacity: 0.25,
  },
  queuePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    height: 30,
    paddingHorizontal: 10,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  queueCount: {
    fontSize: 12.5,
    fontWeight: '800',
  },
  backRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  viewSeg: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 3,
  },
  viewSegItem: {
    width: 30,
    height: 28,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.4,
    marginBottom: 12,
    marginTop: 6,
  },
  wrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  chip: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  empty: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
    paddingTop: 80,
  },
  emptyIcon: {
    width: 72,
    height: 72,
    borderRadius: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
  coverBackdrop: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  coverSheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 20,
    paddingTop: 18,
  },
  coverHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  coverReset: {
    marginTop: 16,
    height: 46,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
