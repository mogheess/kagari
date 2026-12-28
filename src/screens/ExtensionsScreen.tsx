import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  StyleSheet,
  FlatList,
  ActivityIndicator,
  Alert,
  AppState,
  ScrollView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { useTheme } from '../theme/ThemeProvider';
import { getEngine } from '../engine';
import { refreshSources } from '../sources/sourcesStore';
import { syncRepoSigningKeys } from '../sources/repoTrust';
import { Icon } from '../components/Icon';
import { ExtensionIcon } from '../components/ExtensionIcon';
import {
  computeExtensionUpdates,
  getExtensionUpdates,
  markExtensionUpdated,
  setExtensionUpdates,
} from '../sources/extensionUpdates';
import type { AvailableExtensionDto, ExtensionDto, RepoDto } from '../engine/types';
import { usePreferredLanguages } from '../sources/languageOrder';
import {
  partitionLanguages,
  useFavoriteLanguages,
  useLanguageFilterMode,
} from '../sources/favoriteLanguages';
import { langLabel, languageRank } from '../utils/lang';

type Tab = 'browse' | 'installed';

/** Turns raw network/HTTP errors into a calmer, human explanation. */
function friendlyInstallError(message: string): string {
  const m = message.toLowerCase();
  if (m.includes('403') || m.includes('429') || m.includes('blocked')) {
    return 'The repo looks rate-limited or blocked right now. Try again in a moment.';
  }
  if (m.includes('404')) {
    return 'This file is missing from the repo (404). The mirror may be down.';
  }
  if (m.includes('5')) {
    if (m.includes('500') || m.includes('502') || m.includes('503') || m.includes('504')) {
      return 'The repo server is temporarily down. Try again shortly.';
    }
  }
  if (m.includes('network') || m.includes('timeout') || m.includes('timed out') || m.includes('failed to fetch')) {
    return 'Network problem reaching the repo. Check your connection and retry.';
  }
  return message;
}

export function ExtensionsScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const engine = getEngine();

  const [tab, setTab] = useState<Tab>(() =>
    getExtensionUpdates().length > 0 ? 'installed' : 'browse',
  );
  // Progress of an "Update all" run; null when idle.
  const [batch, setBatch] = useState<{ done: number; total: number; current: string } | null>(
    null,
  );
  const [repos, setRepos] = useState<RepoDto[]>([]);
  const [available, setAvailable] = useState<AvailableExtensionDto[]>([]);
  const [installedExts, setInstalledExts] = useState<ExtensionDto[]>([]);
  const [loadingAvail, setLoadingAvail] = useState(false);
  const [repoError, setRepoError] = useState<string | null>(null);

  const [repoInput, setRepoInput] = useState('');
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [lang, setLang] = useState(''); // '' = all languages
  const [busyPkg, setBusyPkg] = useState<string | null>(null);
  // pkg -> error message for installs that failed (repo blocked, APK down, etc.)
  const [failedPkgs, setFailedPkgs] = useState<Record<string, string>>({});

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim().toLowerCase()), 250);
    return () => clearTimeout(t);
  }, [query]);

  const refreshInstalled = useCallback(async () => {
    setInstalledExts(await engine.listExtensions());
  }, [engine]);

  const refreshAvailable = useCallback(async () => {
    setLoadingAvail(true);
    setRepoError(null);
    try {
      const list = await engine.getAvailableExtensions();
      setAvailable(list);
      // The repos' signing keys may have just made installed extensions trusted.
      if (await syncRepoSigningKeys(list)) setInstalledExts(await engine.listExtensions());
    } catch (e) {
      setRepoError(e instanceof Error ? e.message : 'Failed to load repo');
    } finally {
      setLoadingAvail(false);
    }
  }, [engine]);

  const refreshRepos = useCallback(async () => {
    setRepos(await engine.listRepos());
  }, [engine]);

  const reloadAndRefresh = useCallback(async () => {
    await engine.reload();
    await Promise.all([refreshRepos(), refreshInstalled(), refreshAvailable(), refreshSources()]);
  }, [engine, refreshRepos, refreshInstalled, refreshAvailable]);

  useEffect(() => {
    refreshRepos();
    refreshInstalled();
    refreshAvailable();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The Android system installer is a separate activity; when the user returns,
  // re-scan so a freshly installed/removed extension shows up here.
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') void reloadAndRefresh();
    });
    return () => sub.remove();
  }, [reloadAndRefresh]);

  const onAddRepo = async () => {
    const url = repoInput.trim();
    if (!url) return;
    await engine.addRepo(url);
    setRepoInput('');
    await refreshRepos();
    await refreshAvailable();
  };

  const onRemoveRepo = async (url: string) => {
    await engine.removeRepo(url);
    await refreshRepos();
    await refreshAvailable();
    // Its signing key no longer vouches for its extensions.
    await Promise.all([refreshInstalled(), refreshSources()]);
  };

  const clearFailed = (pkg: string) =>
    setFailedPkgs(prev => {
      if (!(pkg in prev)) return prev;
      const next = { ...prev };
      delete next[pkg];
      return next;
    });

  const onInstall = async (ext: AvailableExtensionDto) => {
    setBusyPkg(ext.pkg);
    clearFailed(ext.pkg);
    try {
      await engine.installExtension(ext);
      await refreshInstalled();
      await refreshAvailable();
    } catch (e) {
      // Surface inline (with a Retry affordance) instead of a throwaway alert —
      // repos/APK mirrors are often just temporarily down or rate-limited.
      setFailedPkgs(prev => ({
        ...prev,
        [ext.pkg]: e instanceof Error ? e.message : 'Install failed',
      }));
    } finally {
      setBusyPkg(null);
    }
  };

  /**
   * Updates every outdated extension in turn.
   *
   * Android won't let a sideloaded app install silently, so each APK still
   * opens the system confirmation — the win is not having to find each one in
   * the list. `installExtension` returns when that dialog is *launched*, not
   * when the package changes, so this polls the installed set until the new
   * version shows up before moving on. If it never does, the user dismissed the
   * dialog; stop there rather than stacking more prompts behind it.
   */
  const onUpdateAll = async () => {
    const queue = [...extUpdates];
    if (queue.length === 0 || batch) return;
    let done = 0;
    for (const u of queue) {
      setBatch({ done, total: queue.length, current: u.name });
      setBusyPkg(u.pkg);
      clearFailed(u.pkg);
      try {
        await engine.installExtension(u.ext);
        const deadline = Date.now() + 90_000;
        let landed = false;
        while (Date.now() < deadline) {
          await new Promise<void>(r => setTimeout(() => r(), 1500));
          await engine.reload();
          const list = await engine.listExtensions();
          setInstalledExts(list);
          const installed = list.find(e => e.pkg === u.pkg);
          if (installed && installed.versionCode >= u.ext.versionCode) {
            landed = true;
            break;
          }
        }
        if (!landed) break;
        markExtensionUpdated(u.pkg);
        done += 1;
      } catch (e) {
        setFailedPkgs(prev => ({
          ...prev,
          [u.pkg]: e instanceof Error ? e.message : 'Update failed',
        }));
        break;
      } finally {
        setBusyPkg(null);
      }
    }
    setBatch(null);
    await refreshAvailable();
  };

  // An extension no repo of the user's vouches for loads nothing until it's
  // trusted here; extensions run code inside the app, so say what that means.
  const onTrust = (ext: ExtensionDto) => {
    const hash = ext.signatureHash;
    if (!hash) return;
    Alert.alert(
      `Trust ${ext.name}?`,
      `It isn't signed by any of your repos. Extensions run code inside Kagari, ` +
        `with network access and access to your library. Only trust it if you know ` +
        `where it came from.\n\nSigning key: ${hash.slice(0, 16)}\u2026`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Trust',
          onPress: async () => {
            setBusyPkg(ext.pkg);
            try {
              await engine.trustSignature(ext.pkg, hash);
              await Promise.all([refreshInstalled(), refreshSources()]);
            } finally {
              setBusyPkg(null);
            }
          },
        },
      ],
    );
  };

  const onUninstall = async (pkg: string) => {
    setBusyPkg(pkg);
    try {
      await engine.uninstallExtension(pkg);
      await refreshInstalled();
      await refreshAvailable();
    } finally {
      setBusyPkg(null);
    }
  };

  const installedPkgs = useMemo(
    () => new Set(installedExts.map(e => e.pkg)),
    [installedExts],
  );

  // Repo icons for installed rows whose APK icon couldn't be rendered natively.
  const repoIcons = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of available) if (a.iconUrl) m.set(a.pkg, a.iconUrl);
    return m;
  }, [available]);

  // Installed extensions whose repo has a newer version.
  const extUpdates = useMemo(
    () => computeExtensionUpdates(installedExts, available),
    [installedExts, available],
  );
  const updatesByPkg = useMemo(
    () => new Map(extUpdates.map(u => [u.pkg, u])),
    [extUpdates],
  );

  // Keep the global update store in sync so Profile/Home badges reflect reality.
  useEffect(() => {
    setExtensionUpdates(extUpdates);
  }, [extUpdates]);

  // Installed extensions no longer offered by any repo — Mihon calls these
  // "orphaned". The site usually died or the extension was pulled; it will get
  // no updates and tends to stop working. Only judged once a repo has actually
  // answered, so an empty repo list never flags everything.
  const orphanedPkgs = useMemo(() => {
    if (available.length === 0) return new Set<string>();
    const offered = new Set(available.map(a => a.pkg));
    return new Set(installedExts.filter(e => !offered.has(e.pkg)).map(e => e.pkg));
  }, [installedExts, available]);

  const installedSorted = useMemo(
    () =>
      [...installedExts].sort((a, b) => {
        const rank = (e: ExtensionDto) =>
          !e.trusted ? 0 : updatesByPkg.has(e.pkg) ? 1 : orphanedPkgs.has(e.pkg) ? 2 : 3;
        return rank(a) - rank(b) || a.name.localeCompare(b.name);
      }),
    [installedExts, updatesByPkg, orphanedPkgs],
  );

  // Drives FlatList row re-renders when install state or in-flight pkg changes.
  const listExtra = useMemo(
    () => ({ installedPkgs, busyPkg, failedPkgs, updatesByPkg, orphanedPkgs, repoIcons }),
    [installedPkgs, busyPkg, failedPkgs, updatesByPkg, orphanedPkgs, repoIcons],
  );

  // Language chips: the reader's languages first, then the most common.
  const preferred = usePreferredLanguages();
  const favoriteLangs = useFavoriteLanguages();
  const languageMode = useLanguageFilterMode();
  const languages = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of available) counts.set(e.lang, (counts.get(e.lang) ?? 0) + 1);
    return Array.from(counts.entries())
      .sort(
        (a, b) =>
          languageRank(a[0], preferred) - languageRank(b[0], preferred) || b[1] - a[1],
      )
      .map(([code]) => code);
  }, [available, preferred]);

  const languageGroups = useMemo(
    () => partitionLanguages(languages, favoriteLangs, languageMode),
    [languages, favoriteLangs, languageMode],
  );
  const visibleLanguages = useMemo(
    () => [...languageGroups.favorites, ...languageGroups.rest],
    [languageGroups],
  );
  const activeLang = lang && visibleLanguages.includes(lang) ? lang : '';

  useEffect(() => {
    if (lang && !visibleLanguages.includes(lang)) setLang('');
  }, [lang, visibleLanguages]);

  const filtered = useMemo(() => {
    return available.filter(e => {
      if (activeLang && e.lang !== activeLang) return false;
      if (!debounced) return true;
      if (e.name.toLowerCase().includes(debounced)) return true;
      return e.sources.some(s => s.name.toLowerCase().includes(debounced));
    });
  }, [available, activeLang, debounced]);

  const renderLangChip = (
    key: string,
    label: string,
    active: boolean,
    onPress: () => void,
  ) => (
    <Pressable
      key={key}
      onPress={onPress}
      style={[
        styles.langChip,
        {
          backgroundColor: active ? theme.colors.accent : theme.colors.surface,
          borderColor: active ? theme.colors.accent : theme.colors.border,
        },
      ]}
    >
      <Text
        style={[
          styles.langChipLabel,
          { color: active ? theme.colors.onAccent : theme.colors.textMuted },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );

  const languageSections: { key: string; chips: React.ReactNode[] }[] = [];
  if (languageGroups.showAll) {
    languageSections.push({
      key: 'all',
      chips: [renderLangChip('all', 'All', !activeLang, () => setLang(''))],
    });
  }
  if (languageGroups.favorites.length > 0) {
    languageSections.push({
      key: 'favorites',
      chips: languageGroups.favorites.map(code => {
        const active = code === activeLang;
        return renderLangChip(`lang-${code}`, langLabel(code), active, () =>
          setLang(active && !languageGroups.showAll ? '' : code),
        );
      }),
    });
  }
  if (languageGroups.rest.length > 0) {
    languageSections.push({
      key: 'rest',
      chips: languageGroups.rest.map(code =>
        renderLangChip(`lang-${code}`, langLabel(code), code === activeLang, () => setLang(code)),
      ),
    });
  }

  const renderHeader = () => (
    <View>
      <View style={[styles.segment, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
        {(['browse', 'installed'] as Tab[]).map(t => {
          const active = t === tab;
          return (
            <Pressable
              key={t}
              onPress={() => setTab(t)}
              style={[styles.segmentItem, active && { backgroundColor: theme.colors.accent }]}
            >
              <Text
                style={{
                  color: active ? theme.colors.onAccent : theme.colors.textMuted,
                  fontWeight: '700',
                  fontSize: 13.5,
                }}
              >
                {t === 'browse' ? 'Browse' : `Installed${installedPkgs.size ? ` (${installedPkgs.size})` : ''}`}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {extUpdates.length > 0 ? (
        <Pressable
          onPress={() => setTab('installed')}
          style={[styles.updateBanner, { backgroundColor: theme.colors.surface, borderColor: theme.colors.accent }]}
        >
          <View style={[styles.updateBannerIcon, { backgroundColor: theme.colors.elevated }]}>
            <Icon name="download" size={18} color={theme.colors.accent} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
              {extUpdates.length} update{extUpdates.length === 1 ? '' : 's'} available
            </Text>
            <Text style={{ color: theme.colors.textMuted, fontSize: 12, marginTop: 2 }}>
              {batch
                ? `Updating ${batch.current}\u2026 (${batch.done + 1} of ${batch.total})`
                : tab === 'installed'
                  ? 'Outdated extensions are listed first'
                  : 'Tap to review in Installed'}
            </Text>
          </View>
          {tab === 'browse' ? (
            <Icon name="chevronRight" size={18} color={theme.colors.textFaint} />
          ) : batch ? (
            <ActivityIndicator size="small" color={theme.colors.accent} />
          ) : (
            <Pressable
              onPress={onUpdateAll}
              style={[styles.updatePill, { backgroundColor: theme.colors.accent }]}
            >
              <Icon name="download" size={13} color={theme.colors.onAccent} />
              <Text style={{ color: theme.colors.onAccent, fontWeight: '700', fontSize: 12.5 }}>
                Update all
              </Text>
            </Pressable>
          )}
        </Pressable>
      ) : null}

      {/* Repos */}
      <Text style={[styles.sectionLabel, { color: theme.colors.textFaint, marginTop: 22 }]}>
        REPOSITORIES
      </Text>
      <View
        style={[styles.repoInput, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}
      >
        <Icon name="globe" size={17} color={theme.colors.textMuted} />
        <TextInput
          value={repoInput}
          onChangeText={setRepoInput}
          placeholder="Paste repo index URL"
          placeholderTextColor={theme.colors.textFaint}
          autoCapitalize="none"
          autoCorrect={false}
          style={[styles.repoInputText, { color: theme.colors.text }]}
        />
        <Pressable onPress={onAddRepo} style={[styles.addBtn, { backgroundColor: theme.colors.accent }]}>
          <Text style={{ color: theme.colors.onAccent, fontWeight: '700', fontSize: 13 }}>Add</Text>
        </Pressable>
      </View>

      {repos.length === 0 ? (
        <Text style={[styles.repoHint, { color: theme.colors.textFaint }]}>
          No repositories yet. Paste a source repository URL above (an index.pb or
          index.min.json link) to browse and install extensions.
        </Text>
      ) : (
        repos.map(r => (
          <View
            key={r.url}
            style={[styles.repoRow, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}
          >
            <View style={{ flex: 1 }}>
              <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>{r.name}</Text>
              <Text numberOfLines={1} style={{ color: theme.colors.textFaint, fontSize: 11, marginTop: 2 }}>
                {r.url}
              </Text>
            </View>
            <Pressable hitSlop={10} onPress={() => onRemoveRepo(r.url)}>
              <Icon name="trash" size={18} color={theme.colors.textMuted} />
            </Pressable>
          </View>
        ))
      )}

      {tab === 'browse' && (
        <>
          <View
            style={[styles.searchBar, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}
          >
            <Icon name="search" size={17} color={theme.colors.textMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search extensions"
              placeholderTextColor={theme.colors.textFaint}
              autoCapitalize="none"
              style={[styles.repoInputText, { color: theme.colors.text }]}
            />
            {query ? (
              <Pressable hitSlop={10} onPress={() => setQuery('')}>
                <Icon name="close" size={16} color={theme.colors.textMuted} />
              </Pressable>
            ) : null}
          </View>

          {languages.length > 0 && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.langRow}
              keyboardShouldPersistTaps="handled"
            >
              {languageSections.map((section, index) => (
                <React.Fragment key={section.key}>
                  {index > 0 ? (
                    <View
                      style={[styles.langSeparator, { backgroundColor: theme.colors.border }]}
                    />
                  ) : null}
                  {section.chips}
                </React.Fragment>
              ))}
            </ScrollView>
          )}

          {repoError ? (
            <View style={[styles.notice, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
              <View style={{ flex: 1 }}>
                <Text style={{ color: theme.colors.text, fontSize: 13, fontWeight: '600' }}>
                  Couldn’t load extensions
                </Text>
                <Text style={{ color: theme.colors.textMuted, fontSize: 12, marginTop: 3 }}>
                  {friendlyInstallError(repoError)}
                </Text>
              </View>
              <Pressable
                onPress={refreshAvailable}
                style={[styles.retryBtn, { borderColor: theme.colors.border }]}
              >
                <Icon name="refresh" size={14} color={theme.colors.accent} />
                <Text style={{ color: theme.colors.accent, fontWeight: '700', fontSize: 12.5 }}>Retry</Text>
              </Pressable>
            </View>
          ) : null}

          {loadingAvail ? (
            <View style={{ paddingVertical: 40, alignItems: 'center' }}>
              <ActivityIndicator color={theme.colors.accent} />
              <Text style={{ color: theme.colors.textFaint, fontSize: 12.5, marginTop: 10 }}>
                Loading extensions…
              </Text>
            </View>
          ) : available.length > 0 ? (
            <Text style={[styles.sectionLabel, { color: theme.colors.textFaint, marginBottom: 6 }]}>
              {`${filtered.length} EXTENSIONS`}
            </Text>
          ) : repos.length > 0 ? (
            <Text style={{ color: theme.colors.textFaint, fontSize: 13, paddingVertical: 20 }}>
              No extensions found in this repo.
            </Text>
          ) : null}
        </>
      )}
    </View>
  );

  const renderBrowseRow = (ext: AvailableExtensionDto) => {
    const installed = installedPkgs.has(ext.pkg);
    const busy = busyPkg === ext.pkg;
    const failure = failedPkgs[ext.pkg];
    const failed = !installed && !busy && !!failure;
    return (
      <View
        style={[styles.extRow, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}
      >
        <ExtensionIcon uri={ext.iconUrl} name={ext.name} />
        <View style={{ flex: 1 }}>
          <Text numberOfLines={1} style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
            {ext.name}
          </Text>
          {failed ? (
            <Text numberOfLines={1} style={{ color: '#E5604D', fontSize: 11.5, marginTop: 2 }}>
              {friendlyInstallError(failure)}
            </Text>
          ) : (
            <Text style={{ color: theme.colors.textFaint, fontSize: 11.5, marginTop: 2 }}>
              {`${ext.lang === 'all' ? 'Multi' : ext.lang.toUpperCase()} \u00B7 v${ext.versionName}${
                ext.isNsfw ? '  \u00B7  18+' : ''
              }`}
            </Text>
          )}
        </View>
        <Pressable
          disabled={busy}
          onPress={() => (installed ? onUninstall(ext.pkg) : onInstall(ext))}
          style={[
            styles.installBtn,
            installed
              ? { backgroundColor: theme.colors.elevated, borderColor: theme.colors.border, borderWidth: StyleSheet.hairlineWidth }
              : failed
                ? { backgroundColor: 'transparent', borderColor: '#E5604D', borderWidth: StyleSheet.hairlineWidth }
                : { backgroundColor: theme.colors.accent },
          ]}
        >
          {busy ? (
            <ActivityIndicator size="small" color={installed ? theme.colors.textMuted : theme.colors.onAccent} />
          ) : failed ? (
            <View style={styles.retryInline}>
              <Icon name="refresh" size={13} color="#E5604D" />
              <Text style={{ color: '#E5604D', fontWeight: '700', fontSize: 12.5 }}>Retry</Text>
            </View>
          ) : (
            <Text
              style={{
                color: installed ? theme.colors.textMuted : theme.colors.onAccent,
                fontWeight: '700',
                fontSize: 12.5,
              }}
            >
              {installed ? 'Remove' : 'Install'}
            </Text>
          )}
        </Pressable>
      </View>
    );
  };

  const renderInstalledRow = (ext: ExtensionDto) => {
    const busy = busyPkg === ext.pkg;
    const update = updatesByPkg.get(ext.pkg);
    const orphaned = !update && orphanedPkgs.has(ext.pkg);
    return (
      <View
        style={[styles.extRow, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}
      >
        <ExtensionIcon uri={ext.iconUrl ?? repoIcons.get(ext.pkg)} name={ext.name} />
        <View style={{ flex: 1 }}>
          <Text numberOfLines={1} style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
            {ext.name}
          </Text>
          {!ext.trusted ? (
            <Text style={[styles.rowNote, { color: theme.colors.danger }]}>
              {`v${ext.versionName} \u00B7 Untrusted \u2014 not signed by your repos, so it isn't loaded`}
            </Text>
          ) : update ? (
            <Text style={{ color: theme.colors.accent, fontSize: 11.5, marginTop: 2, fontWeight: '600' }}>
              {update.availableVersionName === ext.versionName
                ? // Same source, rebuilt with a higher versionCode (keiyoushi now
                  // folds the lib version into it). Mihon treats this as an
                  // update too; "1.4.11 → 1.4.11" just needs a better label.
                  `v${ext.versionName} \u00B7 new build available`
                : `v${ext.versionName} \u2192 v${update.availableVersionName}`}
            </Text>
          ) : orphaned ? (
            <Text style={{ color: theme.colors.danger, fontSize: 11.5, marginTop: 2, fontWeight: '600' }}>
              {`v${ext.versionName} \u00B7 Orphaned \u2014 not in any of your repos, so no updates and it may stop working`}
            </Text>
          ) : (
            <Text style={{ color: theme.colors.textFaint, fontSize: 11.5, marginTop: 2 }}>
              {`v${ext.versionName} \u00B7 ${ext.lang.toUpperCase()}`}
            </Text>
          )}
        </View>
        {busy ? (
          <ActivityIndicator size="small" color={theme.colors.textMuted} />
        ) : (
          <>
            {!ext.trusted && ext.signatureHash ? (
              <Pressable
                onPress={() => onTrust(ext)}
                style={[styles.updatePill, styles.trustPill, { borderColor: theme.colors.danger }]}
              >
                <Text style={[styles.pillLabel, { color: theme.colors.danger }]}>Trust</Text>
              </Pressable>
            ) : update ? (
              <Pressable
                onPress={() => onInstall(update.ext)}
                style={[styles.updatePill, { backgroundColor: theme.colors.accent }]}
              >
                <Icon name="download" size={13} color={theme.colors.onAccent} />
                <Text style={{ color: theme.colors.onAccent, fontWeight: '700', fontSize: 12.5 }}>
                  Update
                </Text>
              </Pressable>
            ) : null}
            <Pressable hitSlop={8} onPress={() => onUninstall(ext.pkg)}>
              <Icon name="trash" size={18} color={theme.colors.textMuted} />
            </Pressable>
          </>
        )}
      </View>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <View style={[styles.header, { paddingTop: insets.top + 8, borderColor: theme.colors.border }]}>
        <Pressable hitSlop={10} onPress={() => navigation.goBack()}>
          <Icon name="back" size={24} color={theme.colors.text} />
        </Pressable>
        <Text style={[theme.typography.heading, { color: theme.colors.text }]}>Extensions</Text>
        <View style={{ width: 24 }} />
      </View>

      {tab === 'browse' ? (
        <FlatList
          data={filtered}
          keyExtractor={e => e.pkg}
          extraData={listExtra}
          ListHeaderComponent={renderHeader()}
          renderItem={({ item }) => renderBrowseRow(item)}
          contentContainerStyle={{ padding: 16, paddingBottom: 48 }}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={12}
          windowSize={9}
          removeClippedSubviews
        />
      ) : (
        <FlatList
          data={installedSorted}
          keyExtractor={e => e.pkg}
          extraData={listExtra}
          ListHeaderComponent={renderHeader()}
          renderItem={({ item }) => renderInstalledRow(item)}
          contentContainerStyle={{ padding: 16, paddingBottom: 48 }}
          ListEmptyComponent={
            <Text style={{ color: theme.colors.textFaint, fontSize: 13, paddingVertical: 24 }}>
              No extensions installed yet. Switch to Browse to add some.
            </Text>
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  segment: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  segmentItem: {
    flex: 1,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.4,
    marginBottom: 12,
  },
  repoInput: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingLeft: 14,
    paddingRight: 6,
    height: 48,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  repoInputText: {
    flex: 1,
    fontSize: 14,
    padding: 0,
  },
  addBtn: {
    paddingHorizontal: 16,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  repoHint: {
    fontSize: 12.5,
    lineHeight: 18,
    marginTop: 12,
  },
  repoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    marginTop: 12,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 18,
    paddingHorizontal: 14,
    height: 46,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  langRow: {
    gap: 8,
    paddingVertical: 14,
    alignItems: 'center',
  },
  langChip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  langChipLabel: {
    fontWeight: '600',
    fontSize: 12.5,
  },
  langSeparator: {
    width: 1,
    height: 20,
    marginHorizontal: 2,
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 14,
  },
  retryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    height: 32,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  retryInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  updateBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    marginTop: 16,
  },
  updateBannerIcon: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  updatePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    height: 32,
    paddingHorizontal: 12,
    borderRadius: 999,
  },
  trustPill: {
    borderWidth: StyleSheet.hairlineWidth,
  },
  rowNote: {
    fontSize: 11.5,
    marginTop: 2,
    fontWeight: '600',
  },
  pillLabel: {
    fontWeight: '700',
    fontSize: 12.5,
  },
  extRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 10,
  },
  installBtn: {
    minWidth: 78,
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
