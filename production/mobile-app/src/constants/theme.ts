import '@/global.css';
import { Platform, StatusBar, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export function useHeaderTopPadding(): number {
  const insets = useSafeAreaInsets();
  const minSystemTop =
    Platform.OS === 'ios'
      ? 48
      : Platform.OS === 'android'
      ? Math.max(StatusBar.currentHeight || 0, 38)
      : 14;
  return Math.max(insets.top, minSystemTop) + 12;
}

export const UI = {
  bg: '#FFFFFF',
  surface: '#F5F5F5',
  surfacePressed: '#EAEAEA',
  border: '#EBEBEB',
  text: '#111111',
  subtext: '#737373',
  muted: '#A3A3A3',
  blue: '#0095F6',
  green: '#10B981',
  amber: '#F59E0B',
  red: '#EF4444',
  hairline: StyleSheet.hairlineWidth,
  radius: 12,
  pill: 999,
} as const;

export const Colors = {
  light: {
    text: '#111111',
    background: '#FFFFFF',
    backgroundElement: '#F5F5F5',
    backgroundSelected: '#EAEAEA',
    textSecondary: '#737373',
  },
  dark: {
    text: '#FFFFFF',
    background: '#000000',
    backgroundElement: '#1C1C1E',
    backgroundSelected: '#2C2C2E',
    textSecondary: '#8E8E93',
  },
} as const;

export type ThemeColor = keyof typeof Colors.light & keyof typeof Colors.dark;

export const Fonts = Platform.select({
  ios: {
    sans: 'system-ui',
    serif: 'ui-serif',
    rounded: 'ui-rounded',
    mono: 'ui-monospace',
  },
  default: {
    sans: 'normal',
    serif: 'serif',
    rounded: 'normal',
    mono: 'monospace',
  },
  web: {
    sans: 'var(--font-display)',
    serif: 'var(--font-serif)',
    rounded: 'var(--font-rounded)',
    mono: 'var(--font-mono)',
  },
});

export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
  six: 64,
} as const;

export const BottomTabInset = Platform.select({ ios: 50, android: 72 }) ?? 0;
export const MaxContentWidth = 800;
