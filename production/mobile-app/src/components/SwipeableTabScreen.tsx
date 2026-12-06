import React, {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
} from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  NativeScrollEvent,
  NativeSyntheticEvent,
  PanResponder,
  ScrollView,
  ScrollViewProps,
  StyleProp,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  ViewStyle,
} from 'react-native';
import * as Updates from 'expo-updates';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { UI } from '@/constants/theme';
import { AmbientGlassBackdrop } from '@/components/ui/GlassSurface';

export type TabName = 'index' | 'control' | 'history' | 'revenue' | 'settings';

const TRIGGER_THRESHOLD = 65;
const MAX_PULL = 130;
const REFRESH_HOLD_HEIGHT = 68;

interface PullRefreshContextValue {
  handleScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
}

const PullRefreshContext = createContext<PullRefreshContextValue>({
  handleScroll: () => {},
});

/**
 * Attach to any child ScrollView's `onScroll` (with `scrollEventThrottle={16}`)
 * so pull-to-refresh only activates when scrolled to the top.
 */
export function usePullToRefreshScroll() {
  return useContext(PullRefreshContext).handleScroll;
}

export function PullScrollView({ onScroll, scrollEventThrottle, ...rest }: ScrollViewProps) {
  const handlePullScroll = usePullToRefreshScroll();
  return (
    <ScrollView
      {...rest}
      scrollEventThrottle={scrollEventThrottle ?? 16}
      onScroll={(e) => {
        handlePullScroll(e);
        onScroll?.(e);
      }}
    />
  );
}

interface SwipeableTabScreenProps {
  currentTab?: TabName;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  onRefresh?: () => Promise<void> | void;
}

export function SwipeableTabScreen({
  children,
  style,
  onRefresh,
}: SwipeableTabScreenProps) {
  const insets = useSafeAreaInsets();
  const pullY = useRef(new Animated.Value(0)).current;
  const currentPullRef = useRef(0);
  const isAtTopRef = useRef(true);
  const refreshingRef = useRef(false);
  const readyRef = useRef(false);
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  const [refreshing, setRefreshing] = useState(false);
  const [readyToRefresh, setReadyToRefresh] = useState(false);
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [updatingApp, setUpdatingApp] = useState(false);

  const handleScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      isAtTopRef.current = e.nativeEvent.contentOffset.y <= 2;
    },
    []
  );

  const applyUpdate = useCallback(async () => {
    if (updatingApp) return;
    setUpdatingApp(true);
    try {
      await Updates.fetchUpdateAsync();
      await Updates.reloadAsync();
    } catch {
      setUpdatingApp(false);
      Alert.alert(
        'Update Failed',
        'Could not download the update. Please try again.'
      );
    }
  }, [updatingApp]);

  const checkForAppUpdate = useCallback(async () => {
    if (__DEV__ || !Updates.isEnabled) return;
    try {
      const update = await Updates.checkForUpdateAsync();
      if (update.isAvailable) {
        setUpdateAvailable(true);
        Alert.alert(
          'App Update Available',
          'A new update is ready. Would you like to update and restart now?',
          [
            { text: 'Later', style: 'cancel' },
            { text: 'Update Now', onPress: () => void applyUpdate() },
          ]
        );
      }
    } catch {
      // Ignore transient network/update-check errors during pull-to-refresh
    }
  }, [applyUpdate]);

  const triggerRefresh = useCallback(async () => {
    refreshingRef.current = true;
    setRefreshing(true);
    setReadyToRefresh(false);
    readyRef.current = false;

    Animated.spring(pullY, {
      toValue: REFRESH_HOLD_HEIGHT,
      useNativeDriver: true,
      bounciness: 4,
    }).start();

    try {
      const minSpin = new Promise((resolve) => setTimeout(resolve, 450));
      await Promise.all([
        Promise.resolve(onRefreshRef.current?.()),
        checkForAppUpdate(),
        minSpin,
      ]);
    } finally {
      refreshingRef.current = false;
      setRefreshing(false);
      currentPullRef.current = 0;
      Animated.spring(pullY, {
        toValue: 0,
        useNativeDriver: true,
        bounciness: 3,
      }).start();
    }
  }, [checkForAppUpdate, pullY]);

  const panResponder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, gs) =>
        isAtTopRef.current &&
        !refreshingRef.current &&
        gs.dy > 8 &&
        Math.abs(gs.dy) > Math.abs(gs.dx) * 1.4,
      onPanResponderMove: (_, gs) => {
        const damped = Math.min(MAX_PULL, Math.max(0, gs.dy * 0.55));
        currentPullRef.current = damped;
        pullY.setValue(damped);

        const isReady = damped >= TRIGGER_THRESHOLD;
        if (isReady !== readyRef.current) {
          readyRef.current = isReady;
          setReadyToRefresh(isReady);
        }
      },
      onPanResponderRelease: () => {
        if (currentPullRef.current >= TRIGGER_THRESHOLD) {
          void triggerRefresh();
        } else {
          readyRef.current = false;
          setReadyToRefresh(false);
          currentPullRef.current = 0;
          Animated.spring(pullY, {
            toValue: 0,
            useNativeDriver: true,
            bounciness: 4,
          }).start();
        }
      },
      onPanResponderTerminate: () => {
        if (!refreshingRef.current) {
          readyRef.current = false;
          setReadyToRefresh(false);
          currentPullRef.current = 0;
          Animated.spring(pullY, {
            toValue: 0,
            useNativeDriver: true,
            bounciness: 4,
          }).start();
        }
      },
    })
  ).current;

  const loaderOpacity = pullY.interpolate({
    inputRange: [0, 20, TRIGGER_THRESHOLD],
    outputRange: [0, 0.4, 1],
    extrapolate: 'clamp',
  });

  const loaderScale = pullY.interpolate({
    inputRange: [0, TRIGGER_THRESHOLD],
    outputRange: [0.85, 1],
    extrapolate: 'clamp',
  });

  return (
    <PullRefreshContext.Provider value={{ handleScroll }}>
      <View style={[styles.root, style]} {...panResponder.panHandlers}>
        {/* Revealed pull-to-reload loader behind the sliding window */}
        <Animated.View
          pointerEvents="none"
          style={[
            styles.loaderContainer,
            {
              paddingTop: Math.max(insets.top, 12),
              opacity: loaderOpacity,
              transform: [{ scale: loaderScale }],
            },
          ]}
        >
          {refreshing ? (
            <View style={styles.loaderRow}>
              <ActivityIndicator size="small" color={UI.text} />
              <Text style={styles.loaderText}>Refreshing...</Text>
            </View>
          ) : (
            <View style={styles.loaderRow}>
              <Text style={styles.arrowText}>
                {readyToRefresh ? '↑' : '↓'}
              </Text>
              <Text style={styles.loaderText}>
                {readyToRefresh ? 'Release to reload' : 'Slide down to reload'}
              </Text>
            </View>
          )}
        </Animated.View>

        {/* Whole window slides down with user drag */}
        <Animated.View
          style={[
            styles.window,
            {
              transform: [{ translateY: pullY }],
            },
          ]}
        >
          <AmbientGlassBackdrop />
          {updateAvailable && (
            <TouchableOpacity
              style={[
                styles.updateBanner,
                { paddingTop: Math.max(insets.top, 10) + 6 },
              ]}
              onPress={applyUpdate}
              activeOpacity={0.85}
              disabled={updatingApp}
            >
              {updatingApp ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : null}
              <Text style={styles.updateBannerText}>
                {updatingApp
                  ? 'Downloading update...'
                  : 'App update available · Tap to update'}
              </Text>
            </TouchableOpacity>
          )}
          <View style={{ flex: 1, zIndex: 10 }}>{children}</View>
        </Animated.View>
      </View>
    </PullRefreshContext.Provider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: UI.bg,
  },
  loaderContainer: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 96,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: UI.surfaceStrong,
    borderWidth: 1,
    borderColor: UI.glassBorder,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: UI.pill,
  },
  arrowText: {
    fontSize: 16,
    fontWeight: '700',
    color: UI.text,
  },
  loaderText: {
    fontSize: 13,
    fontWeight: '600',
    color: UI.subtext,
  },
  window: {
    flex: 1,
    backgroundColor: UI.bg,
  },
  updateBanner: {
    backgroundColor: UI.blue,
    paddingBottom: 10,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  updateBannerText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
  },
});
