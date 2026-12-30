import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/ThemeProvider';
import type { CustomBackdrop } from '../theme/customBackdrops';
import { BottomSheet } from './BottomSheet';
import { Icon } from './Icon';

/** Rename, replace or remove one of the user's own backdrops. */
export function CustomBackdropSheet({
  visible,
  backdrop,
  busy,
  onRename,
  onReplace,
  onDelete,
  onClose,
}: {
  visible: boolean;
  backdrop: CustomBackdrop | null;
  busy: boolean;
  onRename: (name: string) => void;
  onReplace: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [name, setName] = useState(backdrop?.name ?? '');

  useEffect(() => {
    if (visible) setName(backdrop?.name ?? '');
  }, [visible, backdrop?.id, backdrop?.name]);

  const canSave = name.trim().length > 0 && !busy;

  return (
    <BottomSheet
      visible={visible}
      onClose={onClose}
      style={[
        styles.sheet,
        {
          backgroundColor: theme.colors.bg,
          borderColor: theme.colors.border,
          paddingBottom: insets.bottom + 14,
        },
      ]}
    >
      <View style={[styles.grabber, { backgroundColor: theme.colors.border }]} />
      <Text style={[theme.typography.heading, { color: theme.colors.text }]}>
        Custom backdrop
      </Text>

      {backdrop ? (
        <Image
          source={{ uri: backdrop.uri }}
          style={[styles.preview, { borderColor: theme.colors.border }]}
          resizeMode="cover"
        />
      ) : null}

      <TextInput
        value={name}
        onChangeText={setName}
        placeholder="Backdrop name"
        placeholderTextColor={theme.colors.textFaint}
        maxLength={32}
        style={[
          styles.input,
          {
            color: theme.colors.text,
            backgroundColor: theme.colors.surface,
            borderColor: theme.colors.border,
          },
        ]}
      />

      <View style={styles.actions}>
        <Pressable
          disabled={!canSave}
          onPress={() => onRename(name.trim())}
          style={[
            styles.primary,
            { backgroundColor: theme.colors.accent },
            !canSave && styles.disabled,
          ]}
        >
          <Text style={[styles.actionLabel, { color: theme.colors.onAccent }]}>
            Save name
          </Text>
        </Pressable>
        <Pressable
          disabled={busy}
          onPress={onReplace}
          style={[
            styles.secondary,
            { backgroundColor: theme.colors.surface, borderColor: theme.colors.border },
            busy && styles.disabled,
          ]}
        >
          {busy ? (
            <ActivityIndicator size="small" color={theme.colors.textMuted} />
          ) : (
            <Icon name="image" size={16} color={theme.colors.text} />
          )}
          <Text style={[styles.actionLabel, { color: theme.colors.text }]}>Replace image</Text>
        </Pressable>
      </View>

      <Pressable
        disabled={busy}
        onPress={onDelete}
        style={[styles.delete, busy && styles.disabled]}
      >
        <Icon name="trash" size={16} color={theme.colors.danger} />
        <Text style={[styles.actionLabel, { color: theme.colors.danger }]}>
          Remove backdrop
        </Text>
      </Pressable>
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
  preview: {
    width: '100%',
    height: 132,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    marginTop: 12,
  },
  input: {
    height: 44,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    fontSize: 14,
    marginTop: 12,
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 12,
  },
  primary: {
    flex: 1,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondary: {
    flex: 1,
    height: 44,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  delete: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    height: 44,
    marginTop: 8,
  },
  actionLabel: {
    fontSize: 14,
    fontWeight: '700',
  },
  disabled: {
    opacity: 0.5,
  },
});
