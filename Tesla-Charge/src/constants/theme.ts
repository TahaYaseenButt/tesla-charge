import '@/global.css';
import { Platform, StatusBar, StyleSheet, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export function useHeaderTopPadding(): number {
  const insets = useSafeAreaInsets();
  const minSystemTop =
    Platform.OS === 'ios'
      ? 48
      : Platform.OS === 'android'
      ? Math.max(StatusBar.currentHeight || 0, 38)
      : 14;
  return Math.max(insets.top, minSystemTop) + 10;
}

export function useBottomDockInset(): number {
  const insets = useSafeAreaInsets();
  return Math.max(insets.bottom, 10) + 6 + 62 + 16;
}

const iosCardShadow: ViewStyle =
  Platform.OS === 'ios'
    ? {
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 8 },
        shadowOpacity: 0.055,
        shadowRadius: 18,
      }
    : {};

const iosPillShadow: ViewStyle =
  Platform.OS === 'ios'
    ? {
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.04,
        shadowRadius: 8,
      }
    : {};

export const UI = {
  bg: '#EEF3FA',
  surface: 'rgba(255, 255, 255, 0.68)',
  surfaceStrong: 'rgba(255, 255, 255, 0.86)',
  surfacePressed: 'rgba(255, 255, 255, 0.94)',
  glassBorder: 'rgba(255, 255, 255, 0.92)',
  glassOutline: 'rgba(15, 23, 42, 0.07)',
  border: 'rgba(15, 23, 42, 0.07)',
  text: '#0F172A',
  subtext: '#64748B',
  muted: '#94A3B8',
  blue: '#007AFF',
  green: '#34C759',
  amber: '#FF9500',
  red: '#FF3B30',
  hairline: StyleSheet.hairlineWidth,
  radius: 22,
  pill: 999,
} as const;

export const GLASS_CARD: ViewStyle = {
  backgroundColor: UI.surface,
  borderWidth: 1,
  borderColor: UI.glassBorder,
  borderRadius: UI.radius,
  ...iosCardShadow,
};

export const GLASS_PILL: ViewStyle = {
  backgroundColor: UI.surface,
  borderWidth: 1,
  borderColor: UI.glassBorder,
  borderRadius: UI.pill,
  ...iosPillShadow,
};

export const GLASS_SEGMENT_BAR: ViewStyle = {
  flexDirection: 'row',
  backgroundColor: 'rgba(15, 23, 42, 0.055)',
  borderRadius: 13,
  padding: 3,
  borderWidth: StyleSheet.hairlineWidth,
  borderColor: 'rgba(255, 255, 255, 0.75)',
};

export const GLASS_SEGMENT_ACTIVE: ViewStyle = {
  backgroundColor: 'rgba(255, 255, 255, 0.96)',
  borderWidth: StyleSheet.hairlineWidth,
  borderColor: 'rgba(15, 23, 42, 0.06)',
  ...iosPillShadow,
};

export const Colors = {
  light: {
    text: '#0F172A',
    background: '#F2F5FA',
    backgroundElement: 'rgba(255, 255, 255, 0.74)',
    backgroundSelected: 'rgba(255, 255, 255, 0.94)',
    textSecondary: '#64748B',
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

export const BottomTabInset = Platform.select({ ios: 112, android: 124 }) ?? 112;
export const MaxContentWidth = 800;
