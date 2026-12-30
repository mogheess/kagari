import React from 'react';
import { NavigationContainer, DefaultTheme, DarkTheme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useTheme } from '../theme/ThemeProvider';
import { TabsScreen } from './TabsScreen';
import { MangaDetailScreen } from '../screens/MangaDetailScreen';
import { ReaderScreen } from '../screens/ReaderScreen';
import { AppearanceScreen } from '../screens/AppearanceScreen';
import { ThemeEditorScreen } from '../screens/ThemeEditorScreen';
import { LanguageSettingsScreen } from '../screens/LanguageSettingsScreen';
import { ChangelogScreen } from '../screens/ChangelogScreen';
import { AdvancedScreen } from '../screens/AdvancedScreen';
import { CustomizeHomeScreen } from '../screens/CustomizeHomeScreen';
import { ExtensionsScreen } from '../screens/ExtensionsScreen';
import { CategoriesScreen } from '../screens/CategoriesScreen';
import { DownloadQueueScreen } from '../screens/DownloadQueueScreen';
import { TierListsScreen } from '../screens/TierListsScreen';
import type { RootStackParamList } from './types';

const Stack = createNativeStackNavigator<RootStackParamList>();

export function RootNavigator() {
  const theme = useTheme();

  const navTheme = {
    ...(theme.scheme === 'dark' ? DarkTheme : DefaultTheme),
    colors: {
      ...(theme.scheme === 'dark' ? DarkTheme : DefaultTheme).colors,
      background: theme.colors.bg,
      card: theme.colors.bg,
      text: theme.colors.text,
      primary: theme.colors.accent,
      border: theme.colors.border,
    },
  };

  return (
    <NavigationContainer theme={navTheme}>
      <Stack.Navigator
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: theme.colors.bg },
          animation: 'slide_from_right',
        }}
      >
        <Stack.Screen name="Tabs" component={TabsScreen} />
        <Stack.Screen name="MangaDetail" component={MangaDetailScreen} />
        <Stack.Screen
          name="Reader"
          component={ReaderScreen}
          options={{ animation: 'fade' }}
        />
        <Stack.Screen name="Appearance" component={AppearanceScreen} />
        <Stack.Screen name="ThemeEditor" component={ThemeEditorScreen} />
        <Stack.Screen name="Languages" component={LanguageSettingsScreen} />
        <Stack.Screen name="Changelog" component={ChangelogScreen} />
        <Stack.Screen name="Advanced" component={AdvancedScreen} />
        <Stack.Screen name="CustomizeHome" component={CustomizeHomeScreen} />
        <Stack.Screen name="Extensions" component={ExtensionsScreen} />
        <Stack.Screen name="Categories" component={CategoriesScreen} />
        <Stack.Screen name="DownloadQueue" component={DownloadQueueScreen} />
        <Stack.Screen name="TierLists" component={TierListsScreen} />
      </Stack.Navigator>
    </NavigationContainer>
  );
}
