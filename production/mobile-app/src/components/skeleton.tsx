import React, { useEffect, useRef } from 'react';
import {
  View,
  StyleSheet,
  Animated,
  Platform,
  ViewStyle,
  StyleProp,
  DimensionValue,
} from 'react-native';
import { UI, useHeaderTopPadding } from '@/constants/theme';

interface SkeletonBlockProps {
  width?: DimensionValue;
  height?: DimensionValue;
  borderRadius?: number;
  style?: StyleProp<ViewStyle>;
}

export function SkeletonBlock({
  width = '100%',
  height = 18,
  borderRadius = 8,
  style,
}: SkeletonBlockProps) {
  const opacity = useRef(new Animated.Value(0.4)).current;

  useEffect(() => {
    const animation = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, {
          toValue: 0.9,
          duration: 750,
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 0.4,
          duration: 750,
          useNativeDriver: true,
        }),
      ])
    );
    animation.start();
    return () => animation.stop();
  }, [opacity]);

  return (
    <Animated.View
      style={[
        styles.skeletonBase,
        { width, height, borderRadius, opacity },
        style,
      ]}
    />
  );
}

export function DashboardSkeleton({ isSingleGun = false }: { isSingleGun?: boolean } = {}) {
  const headerTop = useHeaderTopPadding();
  return (
    <View style={styles.container}>
      <View style={[styles.topBar, { paddingTop: headerTop }]}>
        <SkeletonBlock width={110} height={22} borderRadius={6} />
        <SkeletonBlock width={68} height={28} borderRadius={999} />
      </View>
      <View style={styles.body}>
        <View style={styles.heroStage}>
          <SkeletonBlock width={150} height={180} borderRadius={16} />
        </View>
        <View style={styles.bottomArea}>
          <View style={styles.pillsRow}>
            <SkeletonBlock width={90} height={24} borderRadius={999} />
            {!isSingleGun && <SkeletonBlock width={90} height={24} borderRadius={999} />}
          </View>
          <SkeletonBlock width={140} height={44} borderRadius={10} />
          <SkeletonBlock width="100%" height={54} borderRadius={12} style={{ marginTop: 12 }} />
        </View>
      </View>
    </View>
  );
}

export function HistorySkeleton() {
  const headerTop = useHeaderTopPadding();
  return (
    <View style={styles.container}>
      <View style={[styles.topBar, { paddingTop: headerTop }]}>
        <SkeletonBlock width={90} height={22} borderRadius={6} />
        <SkeletonBlock width={64} height={26} borderRadius={999} />
      </View>
      <View style={[styles.body, { justifyContent: 'flex-start', gap: 14 }]}>
        <SkeletonBlock width="100%" height={36} borderRadius={10} />
        <SkeletonBlock width="100%" height={220} borderRadius={14} />
        {[1, 2, 3].map((k) => (
          <SkeletonBlock key={k} width="100%" height={68} borderRadius={12} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: UI.bg,
  },
  topBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: Platform.OS === 'ios' ? 54 : 32,
    paddingBottom: 12,
    borderBottomWidth: UI.hairline,
    borderBottomColor: UI.border,
  },
  body: {
    flex: 1,
    paddingHorizontal: 16,
    paddingVertical: 16,
    justifyContent: 'space-between',
  },
  skeletonBase: {
    backgroundColor: UI.surface,
  },
  heroStage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bottomArea: {
    alignItems: 'center',
    paddingBottom: 70,
    gap: 8,
  },
  pillsRow: {
    flexDirection: 'row',
    gap: 8,
  },
});
