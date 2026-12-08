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
        style={[styles.nativeBase, style, { backgroundColor: 'transparent' }]}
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
      <View pointerEvents="none" style={styles.topSpecularRim} />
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
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { zIndex: 0, elevation: 0, overflow: 'hidden' }]}>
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
    overflow: 'hidden',
    backgroundColor: 'rgba(255, 255, 255, 0.58)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.95)',
    ...(Platform.OS === 'ios'
      ? {
          shadowColor: '#0F172A',
          shadowOffset: { width: 0, height: 12 },
          shadowOpacity: 0.08,
          shadowRadius: 24,
        }
      : {}),
  },
  topSpecularRim: {
    position: 'absolute',
    top: 0,
    left: 12,
    right: 12,
    height: 1,
    backgroundColor: 'rgba(255, 255, 255, 0.96)',
  },
  fallbackStrong: {
    backgroundColor: 'rgba(255, 255, 255, 0.86)',
  },
  fallbackClear: {
    backgroundColor: 'rgba(255, 255, 255, 0.52)',
  },
  baseCanvas: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: '#EEF3FA',
  },
  orbTopRight: {
    position: 'absolute',
    top: -80,
    right: -60,
    width: 300,
    height: 300,
    borderRadius: 150,
    backgroundColor: 'rgba(0, 122, 255, 0.11)',
  },
  orbCenterLeft: {
    position: 'absolute',
    top: '30%',
    left: -90,
    width: 270,
    height: 270,
    borderRadius: 135,
    backgroundColor: 'rgba(52, 199, 89, 0.085)',
  },
  orbBottomRight: {
    position: 'absolute',
    bottom: -70,
    right: -50,
    width: 280,
    height: 280,
    borderRadius: 140,
    backgroundColor: 'rgba(99, 102, 241, 0.08)',
  },
});
