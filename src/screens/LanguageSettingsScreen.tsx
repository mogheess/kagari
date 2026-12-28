import React, { useMemo, useState } from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  ScrollView,
  TextInput,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { useTheme } from '../theme/ThemeProvider';
import { Icon } from '../components/Icon';
import { useSources } from '../sources/sourcesStore';
import { usePhoneLanguages } from '../sources/languageOrder';
import {
  LANGUAGE_FILTER_MODES,
  addFavoriteLanguage,
  moveFavoriteLanguage,
  removeFavoriteLanguage,
  setLanguageFilterMode,
  useFavoriteLanguages,
  useLanguageFilterMode,
} from '../sources/favoriteLanguages';
import { KNOWN_LANGUAGE_CODES, compareLanguages, langLabel } from '../utils/lang';

/**
 * Favorite languages, their order, and how much of the language filter they
 * show. Favorites lead the Extensions chips and the sheet filter rows; the
 * selector decides whether the rest of the languages are listed too.
 */
export function LanguageSettingsScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const favorites = useFavoriteLanguages();
  const mode = useLanguageFilterMode();
  const sources = useSources();
  const phonePreferred = usePhoneLanguages();
  const [filter, setFilter] = useState('');
  const radioColors = useMemo(
    () => ({
      on: { borderColor: theme.colors.accent, backgroundColor: theme.colors.accent },
      off: { borderColor: theme.colors.border, backgroundColor: 'transparent' },
    }),
    [theme],
  );

  const allCandidates = useMemo(() => {
    const set = new Set<string>();
    for (const code of KNOWN_LANGUAGE_CODES) set.add(code);
    for (const code of phonePreferred) if (code) set.add(code);
    for (const source of sources) if (source.lang) set.add(source.lang);
    return [...set].sort((a, b) => compareLanguages(a, b, phonePreferred));
  }, [sources, phonePreferred]);

  const favoriteKeys = useMemo(
    () => new Set(favorites.map(code => code.toLowerCase())),
    [favorites],
  );
  const q = filter.trim().toLowerCase();
  const candidates = useMemo(
    () =>
      allCandidates.filter(
        code =>
          !favoriteKeys.has(code.toLowerCase()) &&
          (!q ||
            code.toLowerCase().includes(q) ||
            langLabel(code).toLowerCase().includes(q)),
      ),
    [allCandidates, favoriteKeys, q],
  );

  return (
    <View style={[styles.fill, { backgroundColor: theme.colors.bg }]}>
      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <Pressable hitSlop={10} onPress={() => navigation.goBack()}>
          <Icon name="back" size={24} color={theme.colors.text} />
        </Pressable>
        <Text style={[theme.typography.heading, styles.fill, { color: theme.colors.text }]}>
          Languages
        </Text>
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: theme.spacing.lg,
          paddingBottom: insets.bottom + 40,
        }}
      >
        <Text style={[styles.sectionLabel, { color: theme.colors.textFaint }]}>LANGUAGE FILTER</Text>
        <View style={styles.optionList}>
          {LANGUAGE_FILTER_MODES.map(option => {
            const active = option.value === mode;
            return (
              <Pressable
                key={option.value}
                onPress={() => setLanguageFilterMode(option.value)}
                accessibilityRole="radio"
                accessibilityState={{ checked: active, selected: active }}
                style={({ pressed }) => [
                  styles.option,
                  theme.elevation.card,
                  {
                    backgroundColor: pressed ? theme.colors.elevated : theme.colors.surface,
                    borderColor: active ? theme.colors.accent : theme.colors.border,
                    borderWidth: active ? 1.5 : StyleSheet.hairlineWidth,
                  },
                ]}
              >
                <View style={[styles.radio, active ? radioColors.on : radioColors.off]}>
                  {active ? (
                    <Icon name="check" size={12} color={theme.colors.onAccent} strokeWidth={3} />
                  ) : null}
                </View>
                <View style={styles.fill}>
                  <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
                    {option.label}
                  </Text>
                  <Text style={[styles.description, { color: theme.colors.textFaint }]}>
                    {option.description}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>

        <Text style={[styles.sectionLabel, styles.laterSection, { color: theme.colors.textFaint }]}>
          FAVORITE LANGUAGES
        </Text>
        <Text style={[styles.hint, { color: theme.colors.textMuted }]}>
          Shown in this order in the language filter.
        </Text>
        {favorites.length === 0 ? (
          <View
            style={[
              styles.emptyCard,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            ]}
          >
            <Text style={[theme.typography.bodyStrong, { color: theme.colors.text }]}>
              No favorite languages yet
            </Text>
            <Text style={[styles.description, { color: theme.colors.textMuted }]}>
              Add the languages you read below to show them first in the filter.
            </Text>
          </View>
        ) : (
          favorites.map((code, index) => (
            <View
              key={code}
              style={[
                styles.favoriteRow,
                theme.elevation.card,
                { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
              ]}
            >
              <View style={styles.reorder}>
                <Pressable
                  hitSlop={6}
                  disabled={index === 0}
                  onPress={() => moveFavoriteLanguage(code, -1)}
                  accessibilityLabel={`Move ${langLabel(code)} up`}
                >
                  <View style={{ transform: [{ rotate: '180deg' }] }}>
                    <Icon
                      name="chevronDown"
                      size={15}
                      color={index === 0 ? theme.colors.textFaint : theme.colors.textMuted}
                    />
                  </View>
                </Pressable>
                <Pressable
                  hitSlop={6}
                  disabled={index === favorites.length - 1}
                  onPress={() => moveFavoriteLanguage(code, 1)}
                  accessibilityLabel={`Move ${langLabel(code)} down`}
                >
                  <Icon
                    name="chevronDown"
                    size={15}
                    color={
                      index === favorites.length - 1
                        ? theme.colors.textFaint
                        : theme.colors.textMuted
                    }
                  />
                </Pressable>
              </View>
              <Text style={[theme.typography.body, styles.fill, { color: theme.colors.text }]}>
                {langLabel(code)}
              </Text>
              <Pressable
                hitSlop={8}
                onPress={() => removeFavoriteLanguage(code)}
                accessibilityLabel={`Remove ${langLabel(code)}`}
              >
                <Icon name="close" size={17} color={theme.colors.textMuted} />
              </Pressable>
            </View>
          ))
        )}

        <Text style={[styles.sectionLabel, styles.laterSection, { color: theme.colors.textFaint }]}>
          ADD A LANGUAGE
        </Text>
        <View
          style={[
            styles.search,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
          ]}
        >
          <Icon name="search" size={16} color={theme.colors.textMuted} />
          <TextInput
            value={filter}
            onChangeText={setFilter}
            placeholder="Search languages"
            placeholderTextColor={theme.colors.textFaint}
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.searchInput, { color: theme.colors.text }]}
          />
          {filter ? (
            <Pressable hitSlop={10} onPress={() => setFilter('')}>
              <Icon name="close" size={15} color={theme.colors.textMuted} />
            </Pressable>
          ) : null}
        </View>
        {candidates.length > 0 ? (
          <View style={styles.addWrap}>
            {candidates.map(code => (
              <Pressable
                key={code}
                onPress={() => addFavoriteLanguage(code)}
                style={[
                  styles.addChip,
                  { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
                ]}
              >
                <Icon name="plus" size={13} color={theme.colors.accent} />
                <Text style={[styles.addLabel, { color: theme.colors.text }]}>
                  {langLabel(code)}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : (
          <Text style={[styles.hint, { color: theme.colors.textFaint }]}>
            {q ? 'No matching languages.' : 'Every known language is already a favorite.'}
          </Text>
        )}

        <Text style={[styles.note, { color: theme.colors.textFaint }]}>
          Changes apply to the language filter on Extensions, source pickers and Home.
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 16,
    paddingBottom: 14,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.4,
    marginBottom: 10,
  },
  laterSection: {
    marginTop: 28,
  },
  optionList: {
    gap: 10,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: 14,
  },
  radio: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  description: {
    fontSize: 12,
    lineHeight: 17,
    marginTop: 2,
  },
  hint: {
    fontSize: 12.5,
    lineHeight: 18,
    marginBottom: 10,
  },
  emptyCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    padding: 16,
    gap: 4,
  },
  favoriteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 10,
  },
  reorder: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingHorizontal: 4,
  },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 44,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 12,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    padding: 0,
  },
  addWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  addChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  addLabel: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  note: {
    fontSize: 12,
    lineHeight: 17,
    marginTop: 24,
  },
});
