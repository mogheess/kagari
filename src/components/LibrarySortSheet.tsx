import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/ThemeProvider';
import { BottomSheet } from './BottomSheet';
import { Icon } from './Icon';
import {
  resetCustomLibraryOrder,
  setLibrarySortDirection,
  setLibrarySortMode,
  useLibrarySort,
  type LibrarySortMode,
} from '../library/librarySort';

const MODES: { mode: LibrarySortMode; label: string; hint: string }[] = [
  { mode: 'name', label: 'Name', hint: 'Title' },
  { mode: 'artist', label: 'Artist', hint: 'Artist name (falls back to author)' },
  { mode: 'dateAdded', label: 'Date added', hint: 'When added to your library' },
  { mode: 'custom', label: 'Custom order', hint: 'Your own arrangement' },
];

const DIRECTIONS: { value: 'asc' | 'desc'; label: string }[] = [
  { value: 'asc', label: 'Ascending' },
  { value: 'desc', label: 'Descending' },
];

/** Bottom sheet for choosing how the normal library grid is ordered. */
export function LibrarySortSheet({
  visible,
  onClose,
}: {
  visible: boolean;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const sort = useLibrarySort();

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      style={[
        styles.sheet,
        {
          backgroundColor: theme.colors.bg,
          borderColor: theme.colors.border,
          paddingBottom: insets.bottom + 12,
        },
      ]}
    >
      <View style={[styles.grabber, { backgroundColor: theme.colors.border }]} />
      <View style={styles.header}>
        <Text style={[theme.typography.heading, { color: theme.colors.text }]}>Sort library</Text>
        <Pressable hitSlop={10} onPress={onClose} accessibilityLabel="Close sort options">
          <Icon name="close" size={22} color={theme.colors.textMuted} />
        </Pressable>
      </View>

      <View
        style={[
          styles.directionRow,
          { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
        ]}
      >
        {DIRECTIONS.map(dir => {
          const active = sort.direction === dir.value;
          return (
            <Pressable
              key={dir.value}
              onPress={() => setLibrarySortDirection(dir.value)}
              style={[
                styles.directionBtn,
                active && { backgroundColor: theme.colors.accent },
              ]}
            >
              <View
                style={{
                  transform: [{ rotate: dir.value === 'asc' ? '180deg' : '0deg' }],
                }}
              >
                <Icon
                  name="chevronDown"
                  size={15}
                  color={active ? theme.colors.onAccent : theme.colors.textMuted}
                />
              </View>
              <Text
                style={[
                  styles.directionLabel,
                  { color: active ? theme.colors.onAccent : theme.colors.textMuted },
                ]}
              >
                {dir.label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <Text style={[styles.sectionLabel, { color: theme.colors.textFaint }]}>SORT BY</Text>
      {MODES.map(opt => {
        const active = sort.mode === opt.mode;
        return (
          <Pressable
            key={opt.mode}
            onPress={() => setLibrarySortMode(opt.mode)}
            style={({ pressed }) => [
              styles.row,
              {
                opacity: pressed ? 0.65 : 1,
                backgroundColor: active ? theme.colors.surface : 'transparent',
                borderColor: active ? theme.colors.border : 'transparent',
              },
            ]}
          >
            <View style={styles.flex}>
              <Text
                style={[
                  theme.typography.body,
                  { color: active ? theme.colors.accent : theme.colors.text },
                  active && styles.activeLabel,
                ]}
              >
                {opt.label}
              </Text>
              <Text style={[styles.hint, { color: theme.colors.textFaint }]}>{opt.hint}</Text>
            </View>
            {active ? (
              <Icon name="check" size={18} color={theme.colors.accent} />
            ) : (
              <View style={styles.checkSlot} />
            )}
          </Pressable>
        );
      })}

      {sort.mode === 'custom' ? (
        <View
          style={[
            styles.hintBox,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
          ]}
        >
          <Icon name="drag" size={18} color={theme.colors.accent} />
          <View style={styles.flex}>
            <Text style={[styles.hintText, { color: theme.colors.text }]}>
              Long-press and drag covers in your library to reorder them.
            </Text>
            {sort.customOrder.length > 0 ? (
              <Pressable
                hitSlop={6}
                onPress={resetCustomLibraryOrder}
                style={styles.resetButton}
              >
                <Text style={[styles.resetText, { color: theme.colors.accent }]}>
                  Reset custom order
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 18,
  },
  grabber: {
    alignSelf: 'center',
    width: 38,
    height: 4,
    borderRadius: 2,
    marginTop: 8,
    marginBottom: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  directionRow: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 3,
  },
  directionBtn: {
    flex: 1,
    height: 38,
    borderRadius: 9,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.4,
    marginTop: 16,
    marginBottom: 6,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 11,
    paddingHorizontal: 10,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 4,
  },
  hintBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    marginTop: 8,
  },
  directionLabel: {
    fontWeight: '700',
    fontSize: 13,
  },
  activeLabel: {
    fontWeight: '700',
  },
  flex: {
    flex: 1,
  },
  hint: {
    fontSize: 12,
    marginTop: 2,
  },
  checkSlot: {
    width: 18,
  },
  hintText: {
    fontSize: 13,
    fontWeight: '600',
  },
  resetButton: {
    marginTop: 6,
    alignSelf: 'flex-start',
  },
  resetText: {
    fontSize: 13,
    fontWeight: '700',
  },
});
