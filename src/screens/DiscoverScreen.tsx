import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  FlatList,
  Pressable,
  StyleSheet,
  ActivityIndicator,
  RefreshControl,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useTheme, useScreenCanvas } from '../theme/ThemeProvider';
import { useAsync } from '../hooks/useAsync';
import { usePagedCatalog } from '../hooks/usePagedCatalog';
import { makePersistence } from '../store/persist';
import { useFavoriteKeySet, favoriteKey } from '../library/favorites';
import { getEngine } from '../engine';
import { Cover } from '../components/Cover';
import { CoverRail } from '../components/CoverRail';
import { Icon } from '../components/Icon';
import { ExtensionIcon } from '../components/ExtensionIcon';
import { SwipeTabs } from '../components/SwipeTabs';
import { SourcePickerSheet } from '../components/SourcePickerSheet';
import { GlobalSourcesSheet } from '../components/GlobalSourcesSheet';
import { FilterSheet } from '../components/FilterSheet';
import { countChanged } from '../sources/filters';
import { usePinnedSources } from '../sources/pinned';
import { useSourceHealth, unhealthyIds, recordSourceResult } from '../sources/sourceHealth';
import { sourcesThatClosedTheApp } from '../sources/extensionCrashes';
import { useDiscoverIntent, type BrowseMode } from '../sources/discoverIntent';
import { langLabel } from '../utils/lang';
import { needsHumanCheck } from '../engine/errors';
import { useSources } from '../sources/sourcesStore';
import { pickDefaultSource, sortSourcesForPicker } from '../utils/sourceSelect';
import { usePreferredLanguages } from '../sources/languageOrder';
import type { RootStackParamList } from '../navigation/types';
import type { FilterDto, MangaDto, MangasPageDto, SourceDto } from '../engine/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type DiscoverMode = 'source' | 'global';
const TAB_BAR_SPACE = 110;

/** Remembers the last source/browse the user chose so Discover reopens on it. */
const sourceStore = makePersistence<{ sourceId: string; browse: BrowseMode }>(
  '@kagari/discoverSource/v1',
);

/** Shared muted paragraph style for the empty/info cards. */
function emptyText(theme: ReturnType<typeof useTheme>) {
  return {
    color: theme.colors.textMuted,
    fontSize: 13.5,
    lineHeight: 19,
    textAlign: 'center' as const,
    marginTop: 6,
  };
}

export function DiscoverScreen() {
  const theme = useTheme();
  const canvas = useScreenCanvas();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<Nav>();
  const [mode, setMode] = useState<DiscoverMode>('source');
  const [sourceId, setSourceId] = useState('');
  const [browse, setBrowse] = useState<BrowseMode>('popular');
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [chooserOpen, setChooserOpen] = useState(false);
  const [restored, setRestored] = useState(false);
  // Search filters belong to one source; both the defaults and what the user
  // applied are tagged with it so switching sources never carries them over.
  const [filterDefaults, setFilterDefaults] = useState<{ sourceId: string; filters: FilterDto[] } | null>(null);
  const [appliedFilters, setAppliedFilters] = useState<{ sourceId: string; filters: FilterDto[] } | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [fetching, setFetching] = useState(false);

  const allSources = useSources();
  const preferred = usePreferredLanguages();
  const sources = useMemo(
    () => sortSourcesForPicker(allSources, preferred),
    [allSources, preferred],
  );
  const pinned = usePinnedSources();
  const health = useSourceHealth();
  const userPicked = useRef(false);
  const intent = useDiscoverIntent();
  const appliedIntent = useRef(0);

  // Restore the saved source/browse before the default-picker runs, so Discover
  // reopens on the user's last choice instead of resetting to a smart default.
  useEffect(() => {
    let alive = true;
    Promise.all([sourceStore.load(), sourcesThatClosedTheApp()]).then(([saved, closedTheApp]) => {
      if (!alive) return;
      if (saved?.sourceId && closedTheApp.has(saved.sourceId)) {
        // Opening on it again could close the app on every launch. Forgotten
        // for good, not just this once; it can still be picked by hand.
        sourceStore.save({ sourceId: '', browse: saved.browse });
      } else if (saved?.sourceId) {
        userPicked.current = true;
        setSourceId(saved.sourceId);
        if (saved.browse) setBrowse(saved.browse);
      }
      setRestored(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Choose (and auto-correct) the default source until the user picks one. If the
  // current default is a source that recently errored, fall back to a working one.
  useEffect(() => {
    if (!restored || sources.length === 0 || userPicked.current) return;
    const unhealthy = unhealthyIds(health);
    const current = sources.find(s => s.id === sourceId);
    if (current && !unhealthy.has(current.id)) return;
    const def = pickDefaultSource(sources, preferred, { unhealthy });
    if (def && def.id !== sourceId) setSourceId(def.id);
  }, [restored, sources, health, sourceId, preferred]);

  // Persist the user's explicit source/browse choice (not the auto-picked default).
  useEffect(() => {
    if (!userPicked.current || !sourceId) return;
    sourceStore.save({ sourceId, browse });
  }, [sourceId, browse]);

  const selectSource = (id: string) => {
    userPicked.current = true;
    setSourceId(id);
  };

  // A "See all" tap on Home parks a target here; apply it once per request.
  useEffect(() => {
    if (!intent || intent.nonce === appliedIntent.current) return;
    appliedIntent.current = intent.nonce;
    userPicked.current = true;
    setMode('source');
    setSourceId(intent.sourceId);
    setBrowse(intent.browse);
    setQuery(intent.query ?? '');
  }, [intent]);

  // Keep the browse mode coherent: a source that can't do "latest" falls back.
  useEffect(() => {
    const cur = sources.find(s => s.id === sourceId);
    if (browse === 'latest' && cur && !cur.supportsLatest) setBrowse('popular');
  }, [sourceId, sources, browse]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 350);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    if (mode !== 'source' || !sourceId) return;
    let alive = true;
    getEngine()
      .getFilters(sourceId)
      .then(filters => {
        if (alive) setFilterDefaults({ sourceId, filters });
      })
      .catch(() => {
        if (alive) setFilterDefaults({ sourceId, filters: [] });
      });
    return () => {
      alive = false;
    };
  }, [mode, sourceId]);

  const defaultFilters = filterDefaults?.sourceId === sourceId ? filterDefaults.filters : [];
  const activeFilters =
    appliedFilters?.sourceId === sourceId && countChanged(appliedFilters.filters, defaultFilters) > 0
      ? appliedFilters.filters
      : null;
  const activeFilterCount = activeFilters ? countChanged(activeFilters, defaultFilters) : 0;

  const openManga = (m: MangaDto) =>
    navigation.navigate('MangaDetail', { sourceId: m.sourceId, mangaUrl: m.url, preview: m });

  const sidePad = theme.spacing.lg;

  return (
    <View style={{ flex: 1, backgroundColor: canvas }}>
      <View
        style={[
          styles.stickyHeader,
          { paddingTop: insets.top + 8, paddingHorizontal: sidePad, backgroundColor: canvas },
        ]}
      >
        <Text style={[theme.typography.title, { color: theme.colors.text }]}>Discover</Text>

        {/* Source | Global segmented toggle */}
        <View style={[styles.segment, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
          {(['source', 'global'] as const).map(m => {
            const active = mode === m;
            return (
              <Pressable
                key={m}
                onPress={() => setMode(m)}
                style={[styles.segmentItem, active && { backgroundColor: theme.colors.accent }]}
              >
                <Icon
                  name={m === 'source' ? 'grid' : 'search'}
                  size={15}
                  color={active ? theme.colors.onAccent : theme.colors.textMuted}
                />
                <Text
                  style={{
                    color: active ? theme.colors.onAccent : theme.colors.textMuted,
                    fontWeight: '700',
                    fontSize: 13,
                  }}
                >
                  {m === 'source' ? 'Source' : 'Global'}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={[styles.searchBar, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
          <Icon name="search" size={18} color={theme.colors.textMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={mode === 'global' ? 'Search all selected sources' : 'Search manga'}
            placeholderTextColor={theme.colors.textFaint}
            style={[styles.input, { color: theme.colors.text }]}
            returnKeyType="search"
          />
          {query.trim().length > 0 && (query !== debounced || fetching) ? (
            <ActivityIndicator size="small" color={theme.colors.accent} />
          ) : null}
          {query.trim().length > 0 ? (
            <Pressable onPress={() => setQuery('')} hitSlop={8}>
              <Icon name="close" size={16} color={theme.colors.textMuted} />
            </Pressable>
          ) : null}
        </View>

        {mode === 'source' ? (
          <>
            <SourceSelectPill
              source={sources.find(s => s.id === sourceId)}
              visible={sources.length > 0}
              onPress={() => setPickerOpen(true)}
            />
            {sources.length > 0 ? (
              <View style={styles.browseBar}>
                <View style={{ flex: 1 }}>
                  {activeFilters ? (
                    <Pressable
                      onPress={() => setAppliedFilters(null)}
                      style={[styles.browseChip, styles.clearChip, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}
                    >
                      <Text style={{ color: theme.colors.textMuted, fontWeight: '700', fontSize: 13 }}>Filtered</Text>
                      <Icon name="close" size={14} color={theme.colors.textMuted} />
                    </Pressable>
                  ) : !query.trim() ? (
                    <BrowseToggle
                      browse={browse}
                      supportsLatest={!!sources.find(s => s.id === sourceId)?.supportsLatest}
                      onChange={setBrowse}
                    />
                  ) : null}
                </View>
                {defaultFilters.length > 0 ? (
                  <Pressable
                    onPress={() => setFilterOpen(true)}
                    accessibilityLabel="Filters"
                    style={[
                      styles.browseChip,
                      styles.clearChip,
                      activeFilters
                        ? { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent }
                        : { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                    ]}
                  >
                    <Icon name="filter" size={14} color={activeFilters ? theme.colors.onAccent : theme.colors.textMuted} />
                    <Text style={{ color: activeFilters ? theme.colors.onAccent : theme.colors.textMuted, fontWeight: '700', fontSize: 13 }}>
                      {activeFilterCount > 0 ? `Filters ${activeFilterCount}` : 'Filters'}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </>
        ) : (
          <Pressable
            onPress={() => setChooserOpen(true)}
            style={({ pressed }) => [
              styles.sourceSelect,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.border, opacity: pressed ? 0.85 : 1 },
            ]}
          >
            <Icon name="globe" size={16} color={theme.colors.accent} />
            <Text style={{ color: theme.colors.text, fontWeight: '700', fontSize: 14, flex: 1 }} numberOfLines={1}>
              {pinned.length > 0 ? `${pinned.length} source${pinned.length === 1 ? '' : 's'} selected` : 'Choose sources'}
            </Text>
            <Icon name="chevronDown" size={16} color={theme.colors.textMuted} />
          </Pressable>
        )}
      </View>

      <SwipeTabs
        index={mode === 'source' ? 0 : 1}
        count={2}
        onIndexChange={i => setMode(i === 0 ? 'source' : 'global')}
      >
        {mode === 'source' ? (
          <SourceBrowse
            sourceId={sourceId}
            source={sources.find(s => s.id === sourceId)}
            query={debounced}
            browse={browse}
            filters={activeFilters}
            sourcesCount={sources.length}
            onOpenManga={openManga}
            onAddExtensions={() => navigation.navigate('Extensions')}
            onFetchingChange={setFetching}
          />
        ) : (
          <GlobalSearch
            sources={sources}
            pinned={pinned}
            query={debounced}
            onOpenManga={openManga}
            onOpenSource={s => {
              selectSource(s.id);
              setMode('source');
            }}
            onChooseSources={() => setChooserOpen(true)}
          />
        )}
      </SwipeTabs>

      <SourcePickerSheet
        visible={pickerOpen}
        sources={sources}
        selectedId={sourceId}
        onSelect={selectSource}
        onClose={() => setPickerOpen(false)}
      />
      <GlobalSourcesSheet visible={chooserOpen} sources={sources} onClose={() => setChooserOpen(false)} />
      <FilterSheet
        visible={filterOpen}
        sourceName={sources.find(s => s.id === sourceId)?.name}
        current={activeFilters ?? defaultFilters}
        defaults={defaultFilters}
        onApply={filters => setAppliedFilters({ sourceId, filters })}
        onClose={() => setFilterOpen(false)}
      />
    </View>
  );
}

function SourceSelectPill({
  source,
  visible,
  onPress,
}: {
  source?: SourceDto;
  visible: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  if (!visible) return null;
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [
        styles.sourceSelect,
        { backgroundColor: theme.colors.surface, borderColor: theme.colors.border, opacity: pressed ? 0.85 : 1 },
      ]}
    >
      {/* A letter tile stands in for a missing icon, so the name never shifts. */}
      {source ? (
        <ExtensionIcon uri={source.iconUrl} name={source.name} size={22} />
      ) : (
        <Icon name="globe" size={16} color={theme.colors.accent} />
      )}
      <View style={{ flex: 1 }}>
        <Text numberOfLines={1} style={{ color: theme.colors.text, fontWeight: '700', fontSize: 14 }}>
          {source?.name ?? 'Select source'}
        </Text>
      </View>
      {source ? (
        <Text style={[styles.selLang, { color: theme.colors.textMuted, borderColor: theme.colors.border }]}>
          {langLabel(source.lang)}
        </Text>
      ) : null}
      <Icon name="chevronDown" size={16} color={theme.colors.textMuted} />
    </Pressable>
  );
}

/** Popular | Latest browse switch shown while browsing a single source. */
function BrowseToggle({
  browse,
  supportsLatest,
  onChange,
}: {
  browse: BrowseMode;
  supportsLatest: boolean;
  onChange: (b: BrowseMode) => void;
}) {
  const theme = useTheme();
  const options: { key: BrowseMode; label: string }[] = [
    { key: 'popular', label: 'Popular' },
    { key: 'latest', label: 'Latest' },
  ];
  // A source that can't serve "latest" only offers Popular.
  const effective = browse === 'latest' && !supportsLatest ? 'popular' : browse;
  return (
    <View style={styles.browseRow}>
      {options.map(o => {
        if (o.key === 'latest' && !supportsLatest) return null;
        const active = effective === o.key;
        return (
          <Pressable
            key={o.key}
            onPress={() => onChange(o.key)}
            style={[
              styles.browseChip,
              {
                backgroundColor: active ? theme.colors.accent : theme.colors.surface,
                borderColor: active ? theme.colors.accent : theme.colors.border,
              },
            ]}
          >
            <Text
              style={{
                color: active ? theme.colors.onAccent : theme.colors.textMuted,
                fontWeight: '700',
                fontSize: 13,
              }}
            >
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Single-source browse/search (the "individual" mode). */
function SourceBrowse({
  sourceId,
  source,
  query,
  browse,
  filters,
  sourcesCount,
  onOpenManga,
  onAddExtensions,
  onFetchingChange,
}: {
  sourceId: string;
  source?: SourceDto;
  query: string;
  browse: BrowseMode;
  /** Applied search filters, or null for the plain Popular/Latest lists. */
  filters: FilterDto[] | null;
  sourcesCount: number;
  onOpenManga: (m: MangaDto) => void;
  onAddExtensions: () => void;
  onFetchingChange?: (v: boolean) => void;
}) {
  const theme = useTheme();
  const engine = getEngine();
  const { width } = useWindowDimensions();

  const favKeys = useFavoriteKeySet();
  const wantsLatest = browse === 'latest' && !!source?.supportsLatest;
  const q = query.trim();

  const fetchPage = useCallback(
    async (page: number): Promise<MangasPageDto> => {
      if (!sourceId) return { manga: [], hasNextPage: false };
      try {
        // Filters only exist on search, so applied filters turn a plain
        // browse into a search with an empty query (what Mihon does too).
        const res = q || filters
          ? await engine.search(sourceId, q, page, filters ?? undefined)
          : wantsLatest
            ? await engine.getLatest(sourceId, page)
            : await engine.getPopular(sourceId, page);
        if (page === 1) recordSourceResult(sourceId, true);
        return res;
      } catch (e) {
        if (page === 1) recordSourceResult(sourceId, false);
        throw e;
      }
    },
    [engine, sourceId, q, wantsLatest, filters],
  );

  const filtersKey = filters ? JSON.stringify(filters) : '';
  const { items, loading, loadingMore, refreshing, error, reload, loadMore } = usePagedCatalog(
    fetchPage,
    [sourceId, q, wantsLatest, filtersKey],
  );
  const humanCheck = needsHumanCheck(error);

  useEffect(() => {
    onFetchingChange?.(loading);
  }, [loading, onFetchingChange]);

  const gap = 12;
  const cols = 3;
  const sidePad = theme.spacing.lg;
  const coverWidth = Math.floor((width - sidePad * 2 - gap * (cols - 1)) / cols);

  return (
    <FlatList
      data={items}
      numColumns={cols}
      style={{ flex: 1 }}
      keyExtractor={(m, i) => `${m.url}:${i}`}
      showsVerticalScrollIndicator={false}
      // The browse grid grows unbounded with infinite scroll; keep the mounted
      // window small so hundreds of covers don't accumulate.
      windowSize={7}
      initialNumToRender={9}
      maxToRenderPerBatch={9}
      removeClippedSubviews
      columnWrapperStyle={{ paddingHorizontal: sidePad, gap }}
      contentContainerStyle={{ paddingTop: 14, paddingBottom: TAB_BAR_SPACE, gap: 16 }}
      onEndReached={loadMore}
      onEndReachedThreshold={0.6}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={reload}
          tintColor={theme.colors.accent}
          colors={[theme.colors.accent]}
          progressBackgroundColor={theme.colors.surface}
        />
      }
      renderItem={({ item }) => (
        <Cover
          manga={item}
          width={coverWidth}
          inLibrary={favKeys.has(favoriteKey(item.sourceId, item.url))}
          onPress={() => onOpenManga(item)}
        />
      )}
      ListFooterComponent={
        loadingMore ? (
          <View style={{ paddingVertical: 24, alignItems: 'center' }}>
            <ActivityIndicator color={theme.colors.accent} />
          </View>
        ) : null
      }
      ListEmptyComponent={
        loading ? (
          <View style={{ paddingTop: 64, alignItems: 'center' }}>
            <ActivityIndicator color={theme.colors.accent} />
          </View>
        ) : sourcesCount === 0 ? (
          <View style={{ paddingHorizontal: sidePad, paddingTop: 24 }}>
            <View style={[styles.emptyCard, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
              <Icon name="globe" size={26} color={theme.colors.accent} />
              <Text style={[theme.typography.heading, { color: theme.colors.text, marginTop: 12 }]}>No sources yet</Text>
              <Text style={emptyText(theme)}>
                Add an extension repository, then install a source to start browsing and searching.
              </Text>
              <Pressable onPress={onAddExtensions} style={[styles.emptyBtn, { backgroundColor: theme.colors.accent }]}>
                <Icon name="plus" size={16} color={theme.colors.onAccent} />
                <Text style={{ color: theme.colors.onAccent, fontWeight: '700' }}>Add extensions</Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <View style={{ paddingHorizontal: sidePad, paddingTop: 24 }}>
            <View style={[styles.emptyCard, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
              <Icon name={error ? 'globe' : 'search'} size={26} color={theme.colors.textMuted} />
              <Text style={[theme.typography.heading, { color: theme.colors.text, marginTop: 12 }]}>
                {humanCheck
                  ? 'Cloudflare wants a quick check'
                  : error
                    ? "This source didn't respond"
                    : q
                      ? 'No results'
                      : 'Nothing to show'}
              </Text>
              <Text style={emptyText(theme)}>
                {humanCheck
                  ? `${source?.name ?? 'This source'} is asking visitors to prove they are human. Open it in the WebView, pass the check, and come back — the app keeps the result.`
                  : error
                    ? `${source?.name ?? 'The source'} returned an error${
                        /\b(\d{3})\b/.test(error.message) ? ` (${error.message})` : ''
                      }. It may be blocked by Cloudflare or temporarily down.`
                    : q
                      ? `No manga matched "${q}" on ${source?.name ?? 'this source'}.`
                      : 'Pick a source above to start browsing.'}
              </Text>
              {error ? (
                // The action that can actually fix the problem gets the accent.
                <View style={styles.errorActions}>
                  <Pressable
                    onPress={reload}
                    style={[
                      styles.emptyBtn,
                      humanCheck
                        ? { backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border }
                        : { backgroundColor: theme.colors.accent },
                    ]}
                  >
                    <Icon name="refresh" size={16} color={humanCheck ? theme.colors.text : theme.colors.onAccent} />
                    <Text style={{ color: humanCheck ? theme.colors.text : theme.colors.onAccent, fontWeight: '700' }}>Retry</Text>
                  </Pressable>
                  <Pressable
                    onPress={async () => {
                      const url = source?.baseUrl;
                      if (!url) return;
                      try {
                        const cleared = await engine.openInWebView(url);
                        // Resolves when the WebView closes. For a human check,
                        // retrying without a new clearance would only fail again;
                        // for other errors a retry on return is still worth it.
                        if (cleared || !humanCheck) reload();
                      } catch {}
                    }}
                    style={[
                      styles.emptyBtn,
                      humanCheck
                        ? { backgroundColor: theme.colors.accent }
                        : { backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.border },
                    ]}
                  >
                    <Icon name="globe" size={16} color={humanCheck ? theme.colors.onAccent : theme.colors.text} />
                    <Text style={{ color: humanCheck ? theme.colors.onAccent : theme.colors.text, fontWeight: '700' }}>Open in WebView</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          </View>
        )
      }
    />
  );
}

/** Global search: fans the query out to the pinned sources, one rail each. */
function GlobalSearch({
  sources,
  pinned,
  query,
  onOpenManga,
  onOpenSource,
  onChooseSources,
}: {
  sources: SourceDto[];
  pinned: string[];
  query: string;
  onOpenManga: (m: MangaDto) => void;
  onOpenSource: (s: SourceDto) => void;
  onChooseSources: () => void;
}) {
  const theme = useTheme();
  const sidePad = theme.spacing.lg;
  const pinnedSources = sources.filter(s => pinned.includes(s.id));

  const [refreshing, setRefreshing] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const onRefresh = useCallback(() => {
    setRefreshing(true);
    setRefreshNonce(n => n + 1);
    setTimeout(() => setRefreshing(false), 700);
  }, []);

  if (pinnedSources.length === 0) {
    return (
      <View style={{ paddingHorizontal: sidePad, paddingTop: 24 }}>
        <View style={[styles.emptyCard, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
          <Icon name="globe" size={26} color={theme.colors.accent} />
          <Text style={[theme.typography.heading, { color: theme.colors.text, marginTop: 12 }]}>No sources selected</Text>
          <Text style={emptyText(theme)}>
            Global search queries the sources you choose. Pick a few to search them all at once.
          </Text>
          <Pressable onPress={onChooseSources} style={[styles.emptyBtn, { backgroundColor: theme.colors.accent }]}>
            <Icon name="plus" size={16} color={theme.colors.onAccent} />
            <Text style={{ color: theme.colors.onAccent, fontWeight: '700' }}>Choose sources</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (!query.trim()) {
    return (
      <View style={{ alignItems: 'center', paddingTop: 64, paddingHorizontal: 40 }}>
        <Icon name="search" size={26} color={theme.colors.textMuted} />
        <Text style={[theme.typography.heading, { color: theme.colors.text, marginTop: 12, textAlign: 'center' }]}>
          Search {pinnedSources.length} source{pinnedSources.length === 1 ? '' : 's'} at once
        </Text>
        <Text style={[emptyText(theme), { marginTop: 6 }]}>
          Type above to search your selected sources together.
        </Text>
      </View>
    );
  }

  return (
    <FlatList
      data={pinnedSources}
      keyExtractor={s => s.id}
      style={{ flex: 1 }}
      showsVerticalScrollIndicator={false}
      contentContainerStyle={{ paddingTop: 14, paddingBottom: TAB_BAR_SPACE }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={theme.colors.accent}
          colors={[theme.colors.accent]}
          progressBackgroundColor={theme.colors.surface}
        />
      }
      renderItem={({ item }) => (
        <GlobalSearchRow
          source={item}
          query={query}
          refreshNonce={refreshNonce}
          onOpenManga={onOpenManga}
          onOpenSource={onOpenSource}
        />
      )}
    />
  );
}

function GlobalSearchRow({
  source,
  query,
  refreshNonce,
  onOpenManga,
  onOpenSource,
}: {
  source: SourceDto;
  query: string;
  refreshNonce: number;
  onOpenManga: (m: MangaDto) => void;
  onOpenSource: (s: SourceDto) => void;
}) {
  const theme = useTheme();
  const engine = getEngine();
  const favKeys = useFavoriteKeySet();

  const { data, loading, error } = useAsync<MangaDto[]>(async () => {
    try {
      const res = await engine.search(source.id, query, 1);
      recordSourceResult(source.id, true);
      return res.manga.slice(0, 15);
    } catch (e) {
      recordSourceResult(source.id, false);
      throw e;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.id, query, refreshNonce]);

  const count = data?.length ?? 0;

  return (
    <View style={{ marginBottom: theme.spacing.xl }}>
      <Pressable
        onPress={() => onOpenSource(source)}
        style={({ pressed }) => [styles.railHeader, { paddingHorizontal: theme.spacing.lg, opacity: pressed ? 0.7 : 1 }]}
      >
        <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]} numberOfLines={1}>
          {source.name}
        </Text>
        <Text style={[styles.selLang, { color: theme.colors.textMuted, borderColor: theme.colors.border }]}>
          {langLabel(source.lang)}
        </Text>
        <View style={{ flex: 1 }} />
        <Icon name="chevronRight" size={16} color={theme.colors.textFaint} />
      </Pressable>

      {loading ? (
        <CoverRail data={[]} loading coverWidth={108} onPressItem={onOpenManga} />
      ) : error ? (
        <Text style={[styles.railNote, { color: theme.colors.textFaint }]}>Couldn't reach this source</Text>
      ) : count === 0 ? (
        <Text style={[styles.railNote, { color: theme.colors.textFaint }]}>No results</Text>
      ) : (
        <CoverRail
          data={data ?? []}
          loading={false}
          coverWidth={108}
          inLibraryOf={m => favKeys.has(favoriteKey(m.sourceId, m.url))}
          onPressItem={onOpenManga}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  stickyHeader: {
    paddingBottom: 14,
  },
  segment: {
    flexDirection: 'row',
    marginTop: 14,
    padding: 3,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 3,
  },
  segmentItem: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    borderRadius: 9,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
    paddingHorizontal: 14,
    height: 44,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  input: {
    flex: 1,
    fontSize: 15,
    padding: 0,
  },
  sourceSelect: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 12,
    paddingHorizontal: 14,
    height: 46,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  browseRow: {
    flexDirection: 'row',
    gap: 8,
  },
  browseBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
  },
  clearChip: {
    flexDirection: 'row',
    gap: 6,
    alignSelf: 'flex-start',
  },
  browseChip: {
    paddingHorizontal: 16,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: StyleSheet.hairlineWidth,
  },
  selLang: {
    fontSize: 11,
    fontWeight: '700',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 7,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  railHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 10,
  },
  railNote: {
    paddingHorizontal: 16,
    fontSize: 13,
    paddingVertical: 8,
  },
  emptyCard: {
    alignItems: 'center',
    padding: 24,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
  },
  emptyBtn: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
    justifyContent: 'center',
    height: 46,
    paddingHorizontal: 20,
    borderRadius: 14,
    marginTop: 18,
  },
  errorActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 18,
    flexWrap: 'wrap',
    justifyContent: 'center',
  },
});
