import React, { useEffect, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/ThemeProvider';
import { COLOR_SWATCHES } from '../theme/swatches';
import {
  hexToHsv,
  hsvToHex,
  normalizeHexColor,
  type Hsv,
} from '../utils/color';
import { BottomSheet } from './BottomSheet';
import { ColorWheel } from './ColorWheel';

const FALLBACK_HSV: Hsv = { h: 0, s: 0, v: 0 };

function initialHsv(value: string): Hsv {
  const normalized = normalizeHexColor(value);
  return (normalized && hexToHsv(normalized)) || FALLBACK_HSV;
}

/** Colour picker: wheel + brightness, curated swatches and a hex field. */
export function ColorPickerSheet({
  visible,
  title,
  value,
  onSelect,
  onClose,
}: {
  visible: boolean;
  title: string;
  value: string;
  onSelect: (hex: string) => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState(value);
  const [hsv, setHsv] = useState<Hsv>(() => initialHsv(value));

  useEffect(() => {
    if (!visible) return;
    const normalized = normalizeHexColor(value) ?? value;
    setDraft(normalized);
    setHsv(initialHsv(normalized));
  }, [visible, value]);

  const normalized = normalizeHexColor(draft);
  const close = () => {
    Keyboard.dismiss();
    onClose();
  };
  const choose = (hex: string) => {
    onSelect(hex);
    close();
  };
  const applyHsv = (next: Hsv) => {
    setHsv(next);
    setDraft(hsvToHex(next.h, next.s, next.v));
  };
  const onHexChange = (text: string) => {
    setDraft(text);
    const parsed = normalizeHexColor(text);
    const next = parsed ? hexToHsv(parsed) : null;
    if (next) setHsv(next);
  };

  return (
    <BottomSheet
      visible={visible}
      onClose={close}
      avoidKeyboard
      style={[
        styles.sheet,
        {
          backgroundColor: theme.colors.bg,
          borderColor: theme.colors.border,
          paddingBottom: insets.bottom + 16,
        },
      ]}
    >
      <View style={[styles.grabber, { backgroundColor: theme.colors.border }]} />
      <Text style={[theme.typography.heading, { color: theme.colors.text }]}>{title}</Text>
      <Text style={[styles.hint, { color: theme.colors.textMuted }]}>
        Drag the wheel, pick a swatch or enter a hex colour.
      </Text>

      <View style={styles.wheelWrap}>
        <ColorWheel value={hsv} onChange={applyHsv} />
      </View>

      <View style={styles.grid}>
        {COLOR_SWATCHES.map(hex => {
          const selected = normalized === hex.toLowerCase();
          return (
            <Pressable
              key={hex}
              onPress={() => choose(hex)}
              accessibilityRole="button"
              accessibilityLabel={`Colour ${hex}`}
              style={[
                styles.swatch,
                {
                  backgroundColor: hex,
                  borderColor: selected ? theme.colors.accent : theme.colors.border,
                },
                selected ? styles.swatchSelected : styles.swatchIdle,
              ]}
            />
          );
        })}
      </View>

      <View style={styles.hexRow}>
        <View
          style={[
            styles.previewSwatch,
            {
              backgroundColor: normalized ?? theme.colors.surface,
              borderColor: theme.colors.border,
            },
          ]}
        />
        <TextInput
          value={draft}
          onChangeText={onHexChange}
          onBlur={() => {
            const next = normalizeHexColor(draft);
            if (next) setDraft(next);
          }}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={7}
          placeholder="#RRGGBB"
          placeholderTextColor={theme.colors.textFaint}
          style={[
            styles.input,
            {
              color: theme.colors.text,
              backgroundColor: theme.colors.surface,
              borderColor: normalized ? theme.colors.border : theme.colors.danger,
            },
          ]}
        />
        <Pressable
          disabled={!normalized}
          onPress={() => normalized && choose(normalized)}
          accessibilityRole="button"
          style={[
            styles.apply,
            { backgroundColor: theme.colors.accent },
            !normalized && styles.disabled,
          ]}
        >
          <Text style={[styles.applyLabel, { color: theme.colors.onAccent }]}>Apply</Text>
        </Pressable>
      </View>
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
    paddingTop: 8,
  },
  grabber: {
    alignSelf: 'center',
    width: 38,
    height: 4,
    borderRadius: 2,
    marginBottom: 12,
  },
  hint: {
    fontSize: 12.5,
    marginTop: 4,
    marginBottom: 12,
  },
  wheelWrap: {
    alignItems: 'center',
    marginBottom: 14,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 14,
  },
  swatch: {
    width: 28,
    height: 28,
    borderRadius: 8,
  },
  swatchSelected: {
    borderWidth: 2,
  },
  swatchIdle: {
    borderWidth: StyleSheet.hairlineWidth,
  },
  hexRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  previewSwatch: {
    width: 42,
    height: 42,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  input: {
    flex: 1,
    height: 42,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    fontSize: 14,
  },
  apply: {
    height: 42,
    paddingHorizontal: 16,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyLabel: {
    fontSize: 13,
    fontWeight: '700',
  },
  disabled: {
    opacity: 0.45,
  },
});
