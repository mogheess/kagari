/**
 * Appearance: mode, theme, backdrop, layout, pure black.
 *
 * Built-in looks stay curated; custom themes choose the core colours and derive
 * muted text, borders and glass so those supporting layers stay coherent. Each
 * look's card is drawn from its own palette, so a new look needs no changes here.
 */
import React, { useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  ToastAndroid,
  View,
  type ImageSourcePropType,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useTheme, useThemePreference, useAppearance, type ThemePreference } from '../theme/ThemeProvider';
import { Icon, type IconName } from '../components/Icon';
import { THEMES } from '../theme/themes';
import { BACKDROPS, customBackdropToBackdrop, type BackdropId } from '../theme/backdrops';
import { customThemeToPreset, useCustomThemes } from '../theme/customThemes';
import {
  addCustomBackdrop,
  customBackdropStorageKey,
  deleteCustomBackdrop,
  newCustomBackdropId,
  updateCustomBackdrop,
  useCustomBackdrops,
  type CustomBackdropId,
} from '../theme/customBackdrops';
import { CustomBackdropSheet } from '../components/CustomBackdropSheet';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { getEngine } from '../engine';
import type { RootStackParamList } from '../navigation/types';

export function AppearanceScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { preference, setPreference } = useThemePreference();
  const { appearance, setAppearance } = useAppearance();
  const customThemes = useCustomThemes();
  const customBackdrops = useCustomBackdrops();
  const [backdropBusy, setBackdropBusy] = useState(false);
  const pickingBackdrop = useRef(false);
  const [sheetBackdropId, setSheetBackdropId] = useState<CustomBackdropId | null>(null);
  const [confirmDeleteBackdrop, setConfirmDeleteBackdrop] = useState<CustomBackdropId | null>(null);

  const themePresets = [...THEMES, ...customThemes.map(customThemeToPreset)];
  const selectedCustomBackdrop = customBackdrops.find(b => b.id === appearance.backdrop);
  const sheetBackdrop = sheetBackdropId
    ? customBackdrops.find(b => b.id === sheetBackdropId) ?? null
    : null;
  const deletingBackdrop = confirmDeleteBackdrop
    ? customBackdrops.find(b => b.id === confirmDeleteBackdrop) ?? null
    : null;

  const pickBackdropImage = async (existingId?: CustomBackdropId) => {
    if (pickingBackdrop.current) return;
    pickingBackdrop.current = true;
    setBackdropBusy(true);
    try {
      const picked = await getEngine().pickCoverImage();
      if (!picked) return;
      const id = existingId ?? newCustomBackdropId();
      const saved = await getEngine().saveCustomCover(
        picked,
        customBackdropStorageKey(id),
      );
      if (existingId) {
        updateCustomBackdrop(existingId, { uri: saved });
        ToastAndroid.show('Backdrop updated', ToastAndroid.SHORT);
      } else {
        const created = addCustomBackdrop(
          `My backdrop ${customBackdrops.length + 1}`,
          saved,
          id,
        );
        setAppearance({ backdrop: created.id });
        ToastAndroid.show('Backdrop added', ToastAndroid.SHORT);
      }
    } catch (e) {
      ToastAndroid.show(
        e instanceof Error ? e.message : 'Could not add that backdrop',
        ToastAndroid.LONG,
      );
    } finally {
      pickingBackdrop.current = false;
      setBackdropBusy(false);
    }
  };

  const renameBackdrop = (name: string) => {
    if (!sheetBackdropId) return;
    updateCustomBackdrop(sheetBackdropId, { name });
    setSheetBackdropId(null);
  };

  const replaceBackdrop = () => {
    if (!sheetBackdropId) return;
    const id = sheetBackdropId;
    setSheetBackdropId(null);
    pickBackdropImage(id).catch(() => {});
  };

  const removeBackdrop = (id: CustomBackdropId) => {
    deleteCustomBackdrop(id);
    if (appearance.backdrop === id) setAppearance({ backdrop: 'none' });
    setConfirmDeleteBackdrop(null);
    setSheetBackdropId(null);
    ToastAndroid.show('Backdrop removed', ToastAndroid.SHORT);
  };

  const backdropChoices: {
    id: BackdropId;
    name: string;
    thumb?: ImageSourcePropType;
    custom?: boolean;
  }[] = [
    { id: 'none', name: 'None' },
    ...BACKDROPS.map(b => ({ id: b.id as BackdropId, name: b.name, thumb: b.thumb })),
    ...customBackdrops.map(c => {
      const item = customBackdropToBackdrop(c);
      return { id: c.id as BackdropId, name: c.name, thumb: item.thumb, custom: true };
    }),
  ];

  const modes: { key: ThemePreference; label: string; icon: IconName }[] = [
    { key: 'system', label: 'Auto', icon: 'settings' },
    { key: 'light', label: 'Light', icon: 'sun' },
    { key: 'dark', label: 'Dark', icon: 'moon' },
  ];

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bg }}>
      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <Pressable hitSlop={10} onPress={() => navigation.goBack()}>
          <Icon name="back" size={24} color={theme.colors.text} />
        </Pressable>
        <Text style={[theme.typography.heading, { color: theme.colors.text, flex: 1 }]}>
          Appearance
        </Text>
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: theme.spacing.lg,
          paddingBottom: insets.bottom + 40,
        }}
      >
        <Text style={[styles.sectionLabel, { color: theme.colors.textFaint }]}>MODE</Text>
        <View style={[styles.segmented, { backgroundColor: theme.colors.surface, borderColor: theme.colors.border }]}>
          {modes.map(m => {
            const active = preference === m.key;
            return (
              <Pressable
                key={m.key}
                onPress={() => setPreference(m.key)}
                style={[
                  styles.segment,
                  active && { backgroundColor: theme.colors.accent },
                ]}
              >
                <Icon
                  name={m.icon}
                  size={16}
                  color={active ? theme.colors.onAccent : theme.colors.textMuted}
                />
                <Text
                  style={{
                    color: active ? theme.colors.onAccent : theme.colors.textMuted,
                    fontWeight: '700',
                    fontSize: 13,
                  }}
                >
                  {m.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <Text style={[styles.sectionLabel, { color: theme.colors.textFaint, marginTop: 28 }]}>
          THEME
        </Text>
        <View style={styles.themeGrid}>
          {themePresets.map(preset => {
            const p = preset.palettes[theme.scheme];
            const active = preset.id === appearance.themeId;
            const isCustom = preset.id.startsWith('custom:');
            return (
              <Pressable
                key={preset.id}
                onPress={() => setAppearance({ themeId: preset.id })}
                style={[
                  styles.themeCard,
                  {
                    backgroundColor: p.surface,
                    borderColor: active ? theme.colors.accent : theme.colors.border,
                    borderWidth: active ? 2 : StyleSheet.hairlineWidth,
                  },
                ]}
              >
                {/* A miniature of the app: canvas, a card, and the accent. */}
                <View style={[styles.preview, { backgroundColor: p.bg }]}>
                  <View style={[styles.previewBar, { backgroundColor: p.accent }]} />
                  <View style={[styles.previewLine, { backgroundColor: p.textMuted }]} />
                  <View
                    style={[styles.previewLine, { backgroundColor: p.border, width: '55%' }]}
                  />
                </View>
                <View style={styles.themeMeta}>
                  <Text numberOfLines={1} style={[styles.themeName, { color: p.text }]}>
                    {preset.name}
                  </Text>
                  {isCustom ? (
                    <Pressable
                      hitSlop={8}
                      onPress={() =>
                        navigation.navigate('ThemeEditor', { themeId: preset.id })
                      }
                      accessibilityRole="button"
                      accessibilityLabel={`Edit ${preset.name}`}
                    >
                      <Icon name="edit" size={14} color={p.textMuted} />
                    </Pressable>
                  ) : null}
                  {active ? (
                    <Icon name="check" size={15} color={theme.colors.accent} />
                  ) : null}
                </View>
                <Text numberOfLines={2} style={[styles.themeHint, { color: p.textFaint }]}>
                  {preset.hint}
                </Text>
              </Pressable>
            );
          })}
          <Pressable
            onPress={() => navigation.navigate('ThemeEditor')}
            accessibilityRole="button"
            accessibilityLabel="Create a theme"
            style={[
              styles.themeCard,
              styles.newThemeCard,
              {
                backgroundColor: theme.colors.surface,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <View
              style={[
                styles.newThemePlus,
                { backgroundColor: theme.colors.elevated, borderColor: theme.colors.border },
              ]}
            >
              <Icon name="plus" size={20} color={theme.colors.accent} />
            </View>
            <Text style={[styles.themeName, { color: theme.colors.text }]}>New theme</Text>
            <Text style={[styles.themeHint, { color: theme.colors.textFaint }]}>
              Choose your own colours
            </Text>
          </Pressable>
        </View>

        <Text style={[styles.sectionLabel, styles.sectionGap, { color: theme.colors.textFaint }]}>
          BACKDROP
        </Text>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          // Bleed to the screen edges so the row scrolls under the padding.
          contentContainerStyle={[styles.backdropRow, { paddingHorizontal: theme.spacing.lg }]}
          style={{ marginHorizontal: -theme.spacing.lg }}
        >
          {backdropChoices.map(b => {
            const active = appearance.backdrop === b.id;
            return (
              <Pressable
                key={b.id}
                onPress={() => setAppearance({ backdrop: b.id })}
                onLongPress={b.custom ? () => setSheetBackdropId(b.id as CustomBackdropId) : undefined}
                accessibilityRole="radio"
                accessibilityState={{ selected: active }}
                accessibilityLabel={`${b.name} backdrop`}
                style={styles.backdropItem}
              >
                <View
                  style={[
                    styles.backdropThumb,
                    active ? styles.backdropThumbActive : null,
                    {
                      backgroundColor: theme.colors.bg,
                      borderColor: active ? theme.colors.accent : theme.colors.border,
                      borderRadius: theme.radius.md,
                    },
                  ]}
                >
                  {b.thumb ? (
                    <Image source={b.thumb} style={styles.backdropImage} resizeMode="cover" />
                  ) : (
                    <Icon name="close" size={20} color={theme.colors.textFaint} />
                  )}
                  {active ? (
                    <View style={[styles.backdropCheck, { backgroundColor: theme.colors.accent }]}>
                      <Icon name="check" size={12} color={theme.colors.onAccent} strokeWidth={3} />
                    </View>
                  ) : null}
                </View>
                <Text
                  numberOfLines={1}
                  style={[
                    styles.backdropName,
                    { color: active ? theme.colors.text : theme.colors.textMuted },
                  ]}
                >
                  {b.name}
                </Text>
              </Pressable>
            );
          })}
          <Pressable
            onPress={() => pickBackdropImage().catch(() => {})}
            disabled={backdropBusy}
            accessibilityRole="button"
            accessibilityLabel="Add your own backdrop"
            style={[styles.backdropItem, backdropBusy && styles.dim]}
          >
            <View
              style={[
                styles.backdropThumb,
                styles.backdropAdd,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: theme.colors.border,
                  borderRadius: theme.radius.md,
                },
              ]}
            >
              {backdropBusy ? (
                <ActivityIndicator size="small" color={theme.colors.textMuted} />
              ) : (
                <Icon name="plus" size={22} color={theme.colors.accent} />
              )}
            </View>
            <Text numberOfLines={1} style={[styles.backdropName, { color: theme.colors.textMuted }]}>
              Add image
            </Text>
          </Pressable>
        </ScrollView>
        <Text style={[styles.backdropHint, { color: theme.colors.textFaint }]}>
          Artwork behind the main tabs. Built-in backdrops tint the built-in looks; your own
          themes and images keep your colours.
        </Text>
        {selectedCustomBackdrop ? (
          <Pressable
            onPress={() => setSheetBackdropId(selectedCustomBackdrop.id)}
            style={styles.manageBackdrop}
          >
            <Icon name="edit" size={13} color={theme.colors.accent} />
            <Text style={[styles.manageBackdropLabel, { color: theme.colors.accent }]}>
              Rename, replace or remove this backdrop
            </Text>
          </Pressable>
        ) : null}

        <Text style={[styles.sectionLabel, { color: theme.colors.textFaint, marginTop: 28 }]}>
          LAYOUT
        </Text>
        <Choice
          label="Density"
          options={[
            { key: 'comfortable', label: 'Comfortable' },
            { key: 'compact', label: 'Compact' },
          ]}
          value={appearance.density}
          onSelect={key => setAppearance({ density: key as typeof appearance.density })}
        />
        <View style={{ height: 10 }} />
        <Choice
          label="Corners"
          options={[
            { key: 'soft', label: 'Soft' },
            { key: 'sharp', label: 'Sharp' },
          ]}
          value={appearance.corners}
          onSelect={key => setAppearance({ corners: key as typeof appearance.corners })}
        />

        <Text style={[styles.sectionLabel, { color: theme.colors.textFaint, marginTop: 28 }]}>
          DISPLAY
        </Text>
        <Toggle
          icon="moon"
          label="Pure black"
          hint={
            theme.scheme === 'dark'
              ? 'Saves power on OLED screens'
              : 'Only applies to the dark theme'
          }
          value={appearance.amoled}
          disabled={theme.scheme !== 'dark'}
          onToggle={() => setAppearance({ amoled: !appearance.amoled })}
        />
      </ScrollView>

      <CustomBackdropSheet
        visible={!!sheetBackdrop}
        backdrop={sheetBackdrop}
        busy={backdropBusy}
        onRename={renameBackdrop}
        onReplace={replaceBackdrop}
        onDelete={() => {
          if (!sheetBackdropId) return;
          setConfirmDeleteBackdrop(sheetBackdropId);
          setSheetBackdropId(null);
        }}
        onClose={() => setSheetBackdropId(null)}
      />

      <ConfirmDialog
        visible={confirmDeleteBackdrop !== null}
        title="Delete backdrop?"
        message={
          deletingBackdrop
            ? `Remove "${deletingBackdrop.name}"? Your theme's colours stay as they are.`
            : undefined
        }
        confirmLabel="Delete"
        destructive
        onConfirm={() => confirmDeleteBackdrop && removeBackdrop(confirmDeleteBackdrop)}
        onCancel={() => setConfirmDeleteBackdrop(null)}
      />
    </View>
  );
}

function Toggle({
  icon,
  label,
  hint,
  value,
  disabled,
  onToggle,
}: {
  icon: IconName;
  label: string;
  hint: string;
  value: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      onPress={onToggle}
      disabled={disabled}
      style={({ pressed }) => [
        styles.row,
        theme.elevation.card,
        {
          backgroundColor: pressed ? theme.colors.elevated : theme.colors.surface,
          borderColor: theme.colors.border,
          opacity: disabled ? 0.45 : 1,
        },
      ]}
    >
      <Icon name={icon} size={20} color={theme.colors.textMuted} />
      <View style={{ flex: 1 }}>
        <Text style={[theme.typography.body, { color: theme.colors.text }]}>{label}</Text>
        <Text style={{ color: theme.colors.textFaint, fontSize: 12, marginTop: 2 }}>{hint}</Text>
      </View>
      <View
        style={[
          styles.toggle,
          {
            backgroundColor: value ? theme.colors.accent : theme.colors.bg,
            borderColor: value ? theme.colors.accent : theme.colors.border,
          },
        ]}
      >
        <View
          style={[
            styles.toggleKnob,
            {
              backgroundColor: value ? theme.colors.onAccent : theme.colors.textFaint,
              alignSelf: value ? 'flex-end' : 'flex-start',
            },
          ]}
        />
      </View>
    </Pressable>
  );
}

function Choice({
  label,
  options,
  value,
  onSelect,
}: {
  label: string;
  options: { key: string; label: string }[];
  value: string;
  onSelect: (key: string) => void;
}) {
  const theme = useTheme();
  return (
    <View>
      <Text style={{ color: theme.colors.textMuted, fontSize: 12.5, marginBottom: 8 }}>
        {label}
      </Text>
      <View
        style={[
          styles.segmented,
          { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
        ]}
      >
        {options.map(opt => {
          const active = opt.key === value;
          return (
            <Pressable
              key={opt.key}
              onPress={() => onSelect(opt.key)}
              style={[styles.segment, active && { backgroundColor: theme.colors.accent }]}
            >
              <Text
                style={{
                  color: active ? theme.colors.onAccent : theme.colors.textMuted,
                  fontWeight: '700',
                  fontSize: 13,
                }}
              >
                {opt.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdropRow: {
    gap: 12,
  },
  backdropItem: {
    width: 76,
    alignItems: 'center',
  },
  backdropThumb: {
    width: 76,
    height: 114,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  backdropThumbActive: {
    borderWidth: 2,
  },
  backdropAdd: {
    borderStyle: 'dashed',
  },
  manageBackdrop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 10,
    alignSelf: 'flex-start',
  },
  manageBackdropLabel: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  dim: {
    opacity: 0.55,
  },
  sectionGap: {
    marginTop: 28,
  },
  backdropHint: {
    fontSize: 12,
    marginTop: 8,
    lineHeight: 17,
  },
  backdropImage: {
    width: '100%',
    height: '100%',
  },
  backdropCheck: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backdropName: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 6,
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
    fontWeight: '800',
    letterSpacing: 1.2,
    marginBottom: 10,
  },
  segmented: {
    flexDirection: 'row',
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 4,
    gap: 4,
  },
  segment: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 10,
    borderRadius: 10,
  },
  themeGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  themeCard: {
    width: '47%',
    borderRadius: 16,
    padding: 12,
    gap: 8,
  },
  newThemeCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderStyle: 'dashed',
    minHeight: 128,
    justifyContent: 'center',
  },
  newThemePlus: {
    width: 38,
    height: 38,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  preview: {
    height: 62,
    borderRadius: 10,
    padding: 9,
    gap: 6,
    justifyContent: 'center',
  },
  previewBar: {
    height: 8,
    width: '42%',
    borderRadius: 999,
  },
  previewLine: {
    height: 5,
    width: '78%',
    borderRadius: 999,
  },
  themeMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  themeName: {
    fontSize: 14,
    fontWeight: '700',
    flex: 1,
  },
  themeHint: {
    fontSize: 11.5,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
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
});
