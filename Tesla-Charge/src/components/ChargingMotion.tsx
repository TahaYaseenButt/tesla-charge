import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import { UI } from '@/constants/theme';

function EnergyPulseDot({
  direction,
  durationMs,
  delayMs,
}: {
  direction: 'left' | 'right';
  durationMs: number;
  delayMs: number;
}) {
  const progress = useSharedValue(0);

  useEffect(() => {
    progress.value = 0;
    progress.value = withDelay(
      delayMs,
      withRepeat(
        withTiming(1, {
          duration: durationMs,
          easing: Easing.inOut(Easing.ease),
        }),
        -1,
        false
      )
    );
  }, [durationMs, delayMs, progress]);

  const animStyle = useAnimatedStyle(() => {
    const p = progress.value;
    const travel = direction === 'left' ? -p * 78 : p * 78;
    const arcY = Math.sin(p * Math.PI) * 14;
    const opacity = p < 0.15 ? p / 0.15 : p > 0.8 ? (1 - p) / 0.2 : 1;
    const scale = 0.75 + Math.sin(p * Math.PI) * 0.45;
    return {
      opacity: opacity * 0.92,
      transform: [{ translateX: travel }, { translateY: arcY }, { scale }],
    };
  });

  return <Animated.View style={[styles.pulseDot, animStyle]} />;
}

export function CableEnergyFlow({
  chargingA,
  chargingB,
  powerA,
  powerB,
}: {
  chargingA: boolean;
  chargingB: boolean;
  powerA: number;
  powerB: number;
}) {
  if (!chargingA && !chargingB) return null;

  const speedA = Math.max(700, Math.min(2200, Math.round(2200 - powerA * 12)));
  const speedB = Math.max(700, Math.min(2200, Math.round(2200 - powerB * 12)));

  return (
    <View pointerEvents="none" style={styles.flowOverlay}>
      {chargingA && (
        <View style={[styles.streamAnchor, styles.streamLeft]}>
          <EnergyPulseDot direction="left" durationMs={speedA} delayMs={0} />
          <EnergyPulseDot direction="left" durationMs={speedA} delayMs={Math.round(speedA * 0.33)} />
          <EnergyPulseDot direction="left" durationMs={speedA} delayMs={Math.round(speedA * 0.66)} />
        </View>
      )}
      {chargingB && (
        <View style={[styles.streamAnchor, styles.streamRight]}>
          <EnergyPulseDot direction="right" durationMs={speedB} delayMs={0} />
          <EnergyPulseDot direction="right" durationMs={speedB} delayMs={Math.round(speedB * 0.33)} />
          <EnergyPulseDot direction="right" durationMs={speedB} delayMs={Math.round(speedB * 0.66)} />
        </View>
      )}
    </View>
  );
}

export function LiquidSocBar({
  soc,
  isCharging,
  height = 5,
}: {
  soc: number;
  isCharging: boolean;
  height?: number;
}) {
  const shimmer = useSharedValue(0);

  useEffect(() => {
    if (!isCharging) {
      shimmer.value = 0;
      return;
    }
    shimmer.value = 0;
    shimmer.value = withRepeat(
      withTiming(1, { duration: 1600, easing: Easing.inOut(Easing.ease) }),
      -1,
      false
    );
  }, [isCharging, shimmer]);

  const shimmerStyle = useAnimatedStyle(() => ({
    opacity: isCharging ? 0.65 : 0,
    transform: [{ translateX: -40 + shimmer.value * 220 }],
  }));

  const pct = Math.min(100, Math.max(0, soc || 0));

  return (
    <View style={[styles.trackBar, { height, borderRadius: height / 2 }]}>
      <View
        style={[
          styles.trackFill,
          {
            width: `${pct}%`,
            borderRadius: height / 2,
            backgroundColor: UI.green,
          },
        ]}
      >
        {isCharging && <Animated.View style={[styles.shimmerSweep, shimmerStyle]} />}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flowOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    justifyContent: 'center',
    alignItems: 'center',
  },
  streamAnchor: {
    position: 'absolute',
    top: '54%',
    width: 12,
    height: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  streamLeft: {
    left: '43%',
  },
  streamRight: {
    right: '43%',
  },
  pulseDot: {
    position: 'absolute',
    width: 9,
    height: 9,
    borderRadius: 4.5,
    backgroundColor: '#34C759',
    shadowColor: '#34C759',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.95,
    shadowRadius: 8,
    elevation: 4,
  },
  trackBar: {
    width: '100%',
    backgroundColor: 'rgba(15, 23, 42, 0.08)',
    overflow: 'hidden',
  },
  trackFill: {
    height: '100%',
    overflow: 'hidden',
  },
  shimmerSweep: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 46,
    backgroundColor: 'rgba(255, 255, 255, 0.55)',
    borderRadius: 999,
  },
});
