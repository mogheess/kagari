import React, { useMemo } from 'react';
import { ScrollView, Pressable, Text, StyleSheet, View } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import { compareLanguages, langLabel } from '../utils/lang';
import {
  clearLanguages,
  isLanguageEnabled,
  setLanguages,
  toggleLanguage,
  useEnabledLanguages,
} from '../sources/languageFilter';
import {
  partitionLanguages,
  useFavoriteLanguages,
  useLanguageFilterMode,
} from '../sources/favoriteLanguages';
import { usePhoneLanguages } from '../sources/languageOrder';
import type { SourceDto } from '../engine/types';

/**
 * Horizontal language filter, built from the languages actually present in the
 * given sources. Favorites come first in the user's order, then a separator and
 * the rest when the display mode allows it. "All" clears the filter. Hidden
 * when there's only one language to choose from (nothing to filter).
 */
export function LanguageFilterRow({ sources }: { sources: SourceDto[] }) {
  const theme = useTheme();
  const enabled = useEnabledLanguages();
  const favoriteCodes = useFavoriteLanguages();
  const mode = useLanguageFilterMode();
  // Not the enabled ones: a chip would jump away from the finger when tapped.
  const preferred = usePhoneLanguages();

  const langs = useMemo(() => {
    const set = new Set(sources.map(s => s.lang).filter(Boolean));
    return [...set].sort((a, b) => compareLanguages(a, b, preferred));
  }, [sources, preferred]);

  const groups = useMemo(
    () => partitionLanguages(langs, favoriteCodes, mode),
    [langs, favoriteCodes, mode],
  );

  const filtering = langs.some(l => isLanguageEnabled(l, enabled));

  if (langs.length < 2) return null;

  const visibleLangs = [...groups.favorites, ...groups.rest];
  const activeVisible = visibleLangs.filter(l => isLanguageEnabled(l, enabled));

  const chip = (key: string, label: string, active: boolean, onPress: () => void) => (
    <Pressable
      key={key}
      onPress={onPress}
      style={[
        styles.chip,
        {
          backgroundColor: active ? theme.colors.accent : theme.colors.surface,
          borderColor: active ? theme.colors.accent : theme.colors.border,
        },
      ]}
    >
      <Text
        style={[
          styles.chipLabel,
          { color: active ? theme.colors.onAccent : theme.colors.textMuted },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );

  const pressLanguage = (code: string) => {
    if (!filtering) {
      setLanguages([code]);
      return;
    }
    // Favorites-only hides the All chip, so keep at least one favorite active.
    if (
      !groups.showAll &&
      activeVisible.length <= 1 &&
      isLanguageEnabled(code, enabled)
    ) {
      return;
    }
    toggleLanguage(code);
  };

  const sections: { key: string; chips: React.ReactNode[] }[] = [];
  // With none of the enabled languages here, every source shows (see
  // filterByLanguages), so All is what's in effect, and a tap starts a
  // new selection rather than adding to languages that aren't installed.
  if (groups.showAll) {
    sections.push({
      key: 'all',
      chips: [chip('all', 'All', !filtering, clearLanguages)],
    });
  }
  if (groups.favorites.length > 0) {
    sections.push({
      key: 'favorites',
      chips: groups.favorites.map(l =>
        chip(`lang-${l}`, langLabel(l), isLanguageEnabled(l, enabled), () => pressLanguage(l)),
      ),
    });
  }
  if (groups.rest.length > 0) {
    sections.push({
      key: 'rest',
      chips: groups.rest.map(l =>
        chip(`lang-${l}`, langLabel(l), isLanguageEnabled(l, enabled), () => pressLanguage(l)),
      ),
    });
  }

  const content: React.ReactNode[] = [];
  sections.forEach((section, index) => {
    if (index > 0) {
      content.push(
        <View
          key={`sep-${section.key}`}
          style={[styles.separator, { backgroundColor: theme.colors.border }]}
        />,
      );
    }
    content.push(...section.chips);
  });

  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.row}
      keyboardShouldPersistTaps="handled"
    >
      {content}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  row: {
    gap: 7,
    paddingVertical: 8,
    paddingRight: 8,
  },
  chip: {
    paddingHorizontal: 12,
    height: 32,
    borderRadius: 9,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipLabel: {
    fontWeight: '700',
    fontSize: 12.5,
  },
  separator: {
    width: 1,
    height: 18,
    alignSelf: 'center',
    marginHorizontal: 2,
  },
});
