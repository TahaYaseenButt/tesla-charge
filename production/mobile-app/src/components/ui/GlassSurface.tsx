import React from 'react';
import { Platform, StyleProp, StyleSheet, View, ViewProps, ViewStyle } from 'react-native';
import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { UI } from '@/constants/theme';

const SUPPORTS_NATIVE_GLASS =
  Platform.OS === 'ios' &&
  typeof isLiquidGlassAvailable === 'function' &&
  (() => {
    try {
      return isLiquidGlassAvailable();
    } catch {
      return false;
    }
  })();

interface GlassSurfaceProps extends ViewProps {
  style?: StyleProp<ViewStyle>;
  intensity?: 'regular' | 'clear' | 'strong';
  interactive?: boolean;
  children?: React.ReactNode;
}

export function GlassSurface({
  style,
  intensity = 'regular',
  interactive = false,
  children,
  ...rest
}: GlassSurfaceProps) {
  if (SUPPORTS_NATIVE_GLASS) {
    return (
      <GlassView
        glassEffectStyle={intensity === 'clear' ? 'clear' : 'regular'}
        isInteractive={interactive}
        colorScheme="light"
        style={[styles.nativeBase, style]}
        {...rest}
      >
        {children}
      </GlassView>
    );
  }

  return (
    <View
      style={[
        styles.fallbackBase,
        intensity === 'strong' && styles.fallbackStrong,
        intensity === 'clear' && styles.fallbackClear,
        style,
      ]}
      {...rest}
    >
      {children}
    </View>
  );
}

/**
 * Subtle iOS-inspired ambient backdrop orbs so translucent glass surfaces
 * show gentle depth on both iPhone and Android without visual clutter.
 */
export function AmbientGlassBackdrop() {
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={styles.baseCanvas} />
      <View style={styles.orbTopRight} />
      <View style={styles.orbCenterLeft} />
      <View style={styles.orbBottomRight} />
    </View>
  );
}

const styles = StyleSheet.create({
  nativeBase: {
    overflow: 'hidden',
  },
  fallbackBase: {
    backgroundColor: UI.surface,
    borderWidth: 1,
    borderColor: UI.glassBorder,
    ...(Platform.OS === 'ios'
      ? {
          shadowColor: '#0F172A',
          shadowOffset: { width: 0, height: 8 },
          shadowOpacity: 0.06,
          shadowRadius: 20,
        }
      : {}),
  },
  fallbackStrong: {
    backgroundColor: UI.surfaceStrong,
  },
  fallbackClear: {
    backgroundColor: 'rgba(255, 255, 255, 0.58)',
  },
  baseCanvas: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: UI.bg,
  },
  orbTopRight: {
    position: 'absolute',
    top: -90,
    right: -70,
    width: 280,
    height: 280,
    borderRadius: 140,
    backgroundColor: 'rgba(0, 122, 255, 0.065)',
  },
  orbCenterLeft: {
    position: 'absolute',
    top: '34%',
    left: -100,
    width: 250,
    height: 250,
    borderRadius: 125,
    backgroundColor: 'rgba(52, 199, 89, 0.045)',
  },
  orbBottomRight: {
    position: 'absolute',
    bottom: -80,
    right: -60,
    width: 260,
    height: 260,
    borderRadius: 130,
    backgroundColor: 'rgba(99, 102, 241, 0.045)',
  },
});
