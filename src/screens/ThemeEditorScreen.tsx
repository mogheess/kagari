import React, { useMemo, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useTheme, useAppearance } from '../theme/ThemeProvider';
import type { ColorScheme } from '../theme/tokens';
import { DEFAULT_THEME_ID, applyAmoled } from '../theme/themes';
import {
  createCustomTheme,
  deleteCustomTheme,
  derivePalette,
  paletteCore,
  resolveThemePreset,
  updateCustomTheme,
  useCustomThemes,
  type ThemeCore,
} from '../theme/customThemes';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ColorPickerSheet } from '../components/ColorPickerSheet';
import { Icon } from '../components/Icon';
import { contrastRatio, normalizeHexColor } from '../utils/color';
import type { RootStackParamList } from '../navigation/types';

type FieldKey = keyof ThemeCore;

const AMOLED_NOTES: Partial<Record<FieldKey, string>> = {
  bg: 'Only tints muted and faint text while Pure black is on',
  surface: 'Ignored while Pure black is on',
  elevated: 'Ignored while Pure black is on',
};

const FIELDS: { key: FieldKey; label: string; hint: string }[] = [
  { key: 'bg', label: 'Background', hint: 'The app canvas behind everything' },
  { key: 'surface', label: 'Surface', hint: 'Cards, rows and sheets' },
  { key: 'elevated', label: 'Elevated', hint: 'Menus and pressed surfaces' },
  { key: 'text', label: 'Text', hint: 'Primary text, muted text is derived' },
  { key: 'accent', label: 'Accent', hint: 'Buttons, selections and highlights' },
  { key: 'onAccent', label: 'Text on accent', hint: 'Labels on accent-filled controls' },
];

type DraftColors = Record<FieldKey, string>;
type DraftPalettes = Record<ColorScheme, DraftColors>;

function colorsFromCore(core: ThemeCore): DraftColors {
  return { ...core };
}

export function ThemeEditorScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const route = useRoute<RouteProp<RootStackParamList, 'ThemeEditor'>>();
  const { appearance, setAppearance } = useAppearance();
  const customThemes = useCustomThemes();
  const editingId = route.params?.themeId;
  const existing = editingId ? customThemes.find(t => t.id === editingId) : undefined;
  // Only the starting point; the draft owns edits after mount.
  const sourcePalettes = resolveThemePreset(appearance.themeId, customThemes).palettes;

  const [name, setName] = useState(existing?.name ?? 'My theme');
  const [draft, setDraft] = useState<DraftPalettes>(() => {
    const base = existing?.palettes ?? sourcePalettes;
    return {
      dark: colorsFromCore(paletteCore(base.dark)),
      light: colorsFromCore(paletteCore(base.light)),
    };
  });
  const [scheme, setScheme] = useState<ColorScheme>(
    theme.scheme === 'light' ? 'light' : 'dark',
  );
  const [pickerField, setPickerField] = useState<FieldKey | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const { valid, palettes } = useMemo(() => {
    const result = {} as DraftPalettes;
    let ok = true;
    for (const s of ['dark', 'light'] as const) {
      const colors = {} as DraftColors;
      for (const field of FIELDS) {
        const normalized = normalizeHexColor(draft[s][field.key]);
        if (!normalized) ok = false;
        colors[field.key] = normalized ?? draft[s][field.key];
      }
      result[s] = colors;
    }
    return { valid: ok, palettes: result };
  }, [draft]);

  const amoledOverrides = appearance.amoled && scheme === 'dark';
  const preview = useMemo(() => {
    const derived = derivePalette(draft[scheme], scheme);
    return amoledOverrides ? applyAmoled(derived) : derived;
  }, [draft, scheme, amoledOverrides]);
  const lowContrast =
    contrastRatio(preview.text, preview.bg) < 4.5 ||
    contrastRatio(preview.onAccent, preview.accent) < 3;
  const canSave = valid && name.trim().length > 0;

  const setField = (key: FieldKey, value: string) => {
    setDraft(prev => ({
      ...prev,
      [scheme]: { ...prev[scheme], [key]: value },
    }));
  };

  const onSave = () => {
    if (!canSave) return;
    const finalPalettes = {
      dark: derivePalette(palettes.dark as ThemeCore, 'dark'),
      light: derivePalette(palettes.light as ThemeCore, 'light'),
    };
    if (existing) {
      updateCustomTheme(existing.id, { name: name.trim(), palettes: finalPalettes });
    } else {
      const created = createCustomTheme(name.trim(), finalPalettes);
      setAppearance({ themeId: created.id });
    }
    navigation.goBack();
  };

  const onDelete = () => {
    setConfirmDelete(false);
    if (!existing) return;
    deleteCustomTheme(existing.id);
    if (appearance.themeId === existing.id) setAppearance({ themeId: DEFAULT_THEME_ID });
    navigation.goBack();
  };

  return (
    <View style={[styles.screen, { backgroundColor: theme.colors.bg }]}>
      <View style={[styles.header, { paddingTop: insets.top + 8 }]}>
        <Pressable hitSlop={10} onPress={() => navigation.goBack()} style={styles.headerSide}>
          <Icon name="back" size={24} color={theme.colors.text} />
        </Pressable>
        <Text style={[theme.typography.heading, styles.fill, { color: theme.colors.text }]}>
          {existing ? 'Edit theme' : 'New theme'}
        </Text>
        <Pressable
          hitSlop={10}
          disabled={!canSave}
          onPress={onSave}
          style={[styles.headerSide, styles.headerRight]}
        >
          <Text
            style={[
              styles.saveLabel,
              { color: canSave ? theme.colors.accent : theme.colors.textFaint },
            ]}
          >
            Save
          </Text>
        </Pressable>
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: theme.spacing.lg,
          paddingBottom: insets.bottom + 40,
        }}
      >
        <Text style={[styles.label, { color: theme.colors.textMuted }]}>NAME</Text>
        <TextInput
          value={name}
          onChangeText={setName}
          placeholder="Theme name"
          placeholderTextColor={theme.colors.textFaint}
          maxLength={32}
          style={[
            styles.nameInput,
            {
              color: theme.colors.text,
              backgroundColor: theme.colors.surface,
              borderColor: theme.colors.border,
            },
          ]}
        />

        <Text style={[styles.sectionLabel, { color: theme.colors.textFaint }]}>COLOURS TO EDIT</Text>
        <View
          style={[
            styles.segmented,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
          ]}
        >
          {(['dark', 'light'] as ColorScheme[]).map(s => {
            const active = scheme === s;
            return (
              <Pressable
                key={s}
                onPress={() => setScheme(s)}
                style={[styles.segment, active && { backgroundColor: theme.colors.accent }]}
              >
                <Icon
                  name={s === 'dark' ? 'moon' : 'sun'}
                  size={15}
                  color={active ? theme.colors.onAccent : theme.colors.textMuted}
                />
                <Text
                  style={[
                    styles.segmentLabel,
                    { color: active ? theme.colors.onAccent : theme.colors.textMuted },
                  ]}
                >
                  {s === 'dark' ? 'Dark' : 'Light'}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {amoledOverrides ? (
          <View
            style={[
              styles.infoBox,
              { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            ]}
          >
            <Text style={[styles.infoTitle, { color: theme.colors.text }]}>
              Pure black is on
            </Text>
            <Text style={[styles.infoText, { color: theme.colors.textMuted }]}>
              In dark mode Surface and Elevated are replaced by Pure black, and Background
              only still tints muted and faint text. Turn Pure black off in Appearance to
              use them.
            </Text>
          </View>
        ) : null}

        <View
          style={[
            styles.preview,
            { backgroundColor: preview.bg, borderColor: theme.colors.border },
          ]}
        >
          <View
            style={[
              styles.previewCard,
              { backgroundColor: preview.surface, borderColor: preview.border },
            ]}
          >
            <View style={styles.previewTopRow}>
              <View style={[styles.previewBar, { backgroundColor: preview.accent }]} />
              <View
                style={[
                  styles.previewElevated,
                  { backgroundColor: preview.elevated, borderColor: preview.border },
                ]}
              >
                <View
                  style={[
                    styles.previewElevatedLine,
                    { backgroundColor: preview.textMuted },
                  ]}
                />
                <View
                  style={[
                    styles.previewElevatedLine,
                    styles.previewElevatedLineShort,
                    { backgroundColor: preview.textFaint },
                  ]}
                />
              </View>
            </View>
            <View style={[styles.previewLine, { backgroundColor: preview.text }]} />
            <View
              style={[
                styles.previewLine,
                styles.previewLineShort,
                { backgroundColor: preview.textMuted },
              ]}
            />
            <View style={[styles.previewButton, { backgroundColor: preview.accent }]}>
              <Text style={[styles.previewButtonLabel, { color: preview.onAccent }]}>
                Accent
              </Text>
            </View>
          </View>
        </View>
        {lowContrast ? (
          <Text style={[styles.warning, { color: theme.colors.danger }]}>
            Some of these colours may be hard to read together.
          </Text>
        ) : null}

        {FIELDS.map(field => {
          const raw = draft[scheme][field.key];
          const normalized = normalizeHexColor(raw);
          const amoledNote = amoledOverrides ? AMOLED_NOTES[field.key] : undefined;
          return (
            <Pressable
              key={field.key}
              onPress={() => setPickerField(field.key)}
              accessibilityRole="button"
              accessibilityLabel={`Pick ${field.label.toLowerCase()} colour`}
              style={[
                styles.colorRow,
                {
                  backgroundColor: theme.colors.surface,
                  borderColor: normalized ? theme.colors.border : theme.colors.danger,
                },
              ]}
            >
              <View
                style={[
                  styles.swatch,
                  {
                    backgroundColor: normalized ?? theme.colors.bg,
                    borderColor: theme.colors.border,
                  },
                ]}
              />
              <View style={styles.fill}>
                <Text style={[styles.fieldLabel, { color: theme.colors.text }]}>
                  {field.label}
                </Text>
                <Text style={[styles.fieldHint, { color: theme.colors.textFaint }]}>
                  {field.hint}
                </Text>
                {amoledNote ? (
                  <Text style={[styles.fieldWarning, { color: theme.colors.danger }]}>
                    {amoledNote}
                  </Text>
                ) : null}
              </View>
              <Icon name="chevronRight" size={18} color={theme.colors.textFaint} />
            </Pressable>
          );
        })}

        {existing ? (
          <Pressable
            onPress={() => setConfirmDelete(true)}
            style={[
              styles.deleteBtn,
              { borderColor: theme.colors.danger, backgroundColor: theme.colors.surface },
            ]}
          >
            <Icon name="trash" size={17} color={theme.colors.danger} />
            <Text style={[styles.deleteLabel, { color: theme.colors.danger }]}>
              Delete theme
            </Text>
          </Pressable>
        ) : null}
      </ScrollView>

      <ColorPickerSheet
        visible={pickerField !== null}
        title={pickerField ? FIELDS.find(f => f.key === pickerField)?.label ?? 'Colour' : 'Colour'}
        value={pickerField ? draft[scheme][pickerField] : ''}
        onSelect={hex => pickerField && setField(pickerField, hex)}
        onClose={() => setPickerField(null)}
      />

      <ConfirmDialog
        visible={confirmDelete}
        title="Delete theme?"
        message="Screens using it will switch back to the default look."
        confirmLabel="Delete"
        destructive
        onConfirm={onDelete}
        onCancel={() => setConfirmDelete(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  fill: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingBottom: 14,
  },
  headerSide: {
    width: 60,
  },
  headerRight: {
    alignItems: 'flex-end',
  },
  saveLabel: {
    fontSize: 15,
    fontWeight: '700',
  },
  label: {
    fontSize: 12.5,
    marginBottom: 8,
  },
  nameInput: {
    height: 46,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    fontSize: 15,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.2,
    marginTop: 24,
    marginBottom: 10,
  },
  segmented: {
    flexDirection: 'row',
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 4,
    gap: 4,
    marginBottom: 14,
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
  segmentLabel: {
    fontSize: 13,
    fontWeight: '700',
  },
  infoBox: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    marginBottom: 12,
    gap: 4,
  },
  infoTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  infoText: {
    fontSize: 12,
    lineHeight: 17,
  },
  preview: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 18,
    marginBottom: 10,
  },
  previewCard: {
    borderRadius: 12,
    padding: 14,
    gap: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  previewTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  previewBar: {
    width: 32,
    height: 5,
    borderRadius: 999,
  },
  previewElevated: {
    width: 68,
    height: 28,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 8,
    justifyContent: 'center',
    gap: 4,
  },
  previewElevatedLine: {
    height: 3,
    borderRadius: 999,
  },
  previewElevatedLineShort: {
    width: '55%',
  },
  previewLine: {
    width: '82%',
    height: 7,
    borderRadius: 999,
  },
  previewLineShort: {
    width: '64%',
  },
  previewButton: {
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    marginTop: 2,
  },
  previewButtonLabel: {
    fontSize: 10,
    fontWeight: '800',
  },
  warning: {
    fontSize: 12,
    marginBottom: 10,
  },
  colorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    marginTop: 10,
  },
  swatch: {
    width: 40,
    height: 40,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  fieldLabel: {
    fontSize: 14,
    fontWeight: '600',
  },
  fieldHint: {
    fontSize: 11.5,
    marginTop: 2,
  },
  fieldWarning: {
    fontSize: 11.5,
    fontWeight: '600',
    marginTop: 3,
  },
  deleteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 48,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    marginTop: 28,
  },
  deleteLabel: {
    fontSize: 14,
    fontWeight: '700',
  },
});
