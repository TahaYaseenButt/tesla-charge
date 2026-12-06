import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Platform,
  useWindowDimensions,
  NativeSyntheticEvent,
  NativeScrollEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SymbolView } from 'expo-symbols';
import { usePathname } from 'expo-router';
import { useAuth } from '@/config/auth';
import { useChargerLive } from '@/hooks/useChargerLive';
import { UI } from '@/constants/theme';
import { GlassSurface } from '@/components/ui/GlassSurface';

import HomeScreen from '@/app/(tabs)/index';
import ControlScreen from '@/app/(tabs)/control';
import HistoryScreen from '@/app/(tabs)/history';
import RevenueScreen from '@/app/(tabs)/revenue';
import SettingsScreen from '@/app/(tabs)/settings';

type TabKey = 'index' | 'control' | 'history' | 'revenue' | 'settings';

interface TabItemConfig {
  key: TabKey;
  label: string;
  sf: string;
  sfOutline: string;
  md: any;
  glyph: string;
}

const ALL_TABS: Record<TabKey, TabItemConfig> = {
  index: {
    key: 'index',
    label: 'Home',
    sf: 'house.fill',
    sfOutline: 'house',
    md: 'home',
    glyph: '⌂',
  },
  control: {
    key: 'control',
    label: 'Control',
    sf: 'bolt.fill',
    sfOutline: 'bolt',
    md: 'electric_bolt',
    glyph: '⚡',
  },
  history: {
    key: 'history',
    label: 'History',
    sf: 'clock.fill',
    sfOutline: 'clock',
    md: 'history',
    glyph: '◷',
  },
  revenue: {
    key: 'revenue',
    label: 'Stats',
    sf: 'chart.bar.fill',
    sfOutline: 'chart.bar',
    md: 'bar_chart',
    glyph: '▮',
  },
  settings: {
    key: 'settings',
    label: 'Settings',
    sf: 'person.crop.circle.fill',
    sfOutline: 'person.crop.circle',
    md: 'settings',
    glyph: '⚙',
  },
};

export default function AppTabs() {
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const { chargerId } = useAuth();
  const { hasAnyGunConnected } = useChargerLive(chargerId || '');
  const pathname = usePathname();

  const [activeIndex, setActiveIndex] = useState(0);
  const activeTabKeyRef = useRef<TabKey>('index');
  const pagerRef = useRef<React.ElementRef<typeof ScrollView>>(null);
  const isProgrammaticScrollRef = useRef(false);

  const visibleTabs = useMemo(() => {
    return [
      ALL_TABS.index,
      ALL_TABS.control,
      ALL_TABS.history,
      ALL_TABS.revenue,
      ALL_TABS.settings,
    ];
  }, []);

  useEffect(() => {
    const currentKey = activeTabKeyRef.current;
    const newIdx = visibleTabs.findIndex((t) => t.key === currentKey);
    if (newIdx >= 0 && newIdx !== activeIndex) {
      setActiveIndex(newIdx);
      pagerRef.current?.scrollTo({ x: newIdx * screenWidth, animated: false });
    } else if (newIdx === -1) {
      setActiveIndex(0);
      activeTabKeyRef.current = 'index';
      pagerRef.current?.scrollTo({ x: 0, animated: false });
    }
  }, [visibleTabs, screenWidth]);

  useEffect(() => {
    if (!pathname) return;
    const clean = pathname.replace(/^\/\(tabs\)/, '').replace(/^\//, '');
    const targetKey: TabKey = clean === '' ? 'index' : (clean as TabKey);
    const targetIdx = visibleTabs.findIndex((t) => t.key === targetKey);
    if (targetIdx >= 0 && targetIdx !== activeIndex) {
      isProgrammaticScrollRef.current = true;
      setActiveIndex(targetIdx);
      activeTabKeyRef.current = targetKey;
      pagerRef.current?.scrollTo({ x: targetIdx * screenWidth, animated: true });
      setTimeout(() => {
        isProgrammaticScrollRef.current = false;
      }, 350);
    }
  }, [pathname, visibleTabs, screenWidth]);

  const handleScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      if (isProgrammaticScrollRef.current) return;
      const offsetX = e.nativeEvent.contentOffset.x;
      const index = Math.round(offsetX / screenWidth);
      if (index >= 0 && index < visibleTabs.length && index !== activeIndex) {
        setActiveIndex(index);
        activeTabKeyRef.current = visibleTabs[index].key;
      }
    },
    [screenWidth, visibleTabs, activeIndex]
  );

  const handleMomentumScrollEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      isProgrammaticScrollRef.current = false;
      const offsetX = e.nativeEvent.contentOffset.x;
      const index = Math.round(offsetX / screenWidth);
      if (index >= 0 && index < visibleTabs.length) {
        setActiveIndex(index);
        activeTabKeyRef.current = visibleTabs[index].key;
      }
    },
    [screenWidth, visibleTabs]
  );

  const handleTabPress = useCallback(
    (index: number) => {
      if (index === activeIndex) return;
      isProgrammaticScrollRef.current = true;
      setActiveIndex(index);
      activeTabKeyRef.current = visibleTabs[index].key;
      pagerRef.current?.scrollTo({ x: index * screenWidth, animated: true });
      setTimeout(() => {
        isProgrammaticScrollRef.current = false;
      }, 350);
    },
    [activeIndex, visibleTabs, screenWidth]
  );

  const bottomPad = Math.max(insets.bottom, 8);

  return (
    <View style={styles.rootContainer}>
      <ScrollView
        ref={pagerRef}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        bounces={false}
        directionalLockEnabled
        nestedScrollEnabled
        scrollEventThrottle={16}
        removeClippedSubviews={false}
        onScroll={handleScroll}
        onMomentumScrollEnd={handleMomentumScrollEnd}
        style={styles.pager}
        contentContainerStyle={{ width: screenWidth * visibleTabs.length }}
      >
        {visibleTabs.map((tab) => (
          <View key={tab.key} style={[styles.pageWrapper, { width: screenWidth }]}>
            {tab.key === 'index' && <HomeScreen />}
            {tab.key === 'control' && <ControlScreen />}
            {tab.key === 'history' && <HistoryScreen />}
            {tab.key === 'revenue' && <RevenueScreen />}
            {tab.key === 'settings' && <SettingsScreen />}
          </View>
        ))}
      </ScrollView>

      {/* Floating Apple Liquid Glass Dock */}
      <View
        pointerEvents="box-none"
        style={[
          styles.dockOuter,
          {
            bottom: Math.max(insets.bottom, 10),
          },
        ]}
      >
        <GlassSurface intensity="strong" interactive style={styles.bottomTabBar}>
          {visibleTabs.map((tab, idx) => {
            const isActive = idx === activeIndex;
            const tintColor = isActive ? UI.blue : UI.subtext;

            return (
              <TouchableOpacity
                key={tab.key}
                onPress={() => handleTabPress(idx)}
                activeOpacity={0.7}
                style={[styles.tabBtn, isActive && styles.tabBtnActive]}
              >
                <SymbolView
                  name={{
                    ios: (isActive ? tab.sf : tab.sfOutline) as any,
                    android: tab.md as any,
                  }}
                  tintColor={tintColor}
                  size={20}
                  fallback={
                    <Text style={{ fontSize: 17, color: tintColor, fontWeight: isActive ? '700' : '500' }}>
                      {tab.glyph}
                    </Text>
                  }
                />
                <Text
                  style={[
                    styles.tabLabel,
                    { color: tintColor, fontWeight: isActive ? '700' : '500' },
                  ]}
                >
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </GlassSurface>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  rootContainer: {
    flex: 1,
    backgroundColor: UI.bg,
  },
  pager: {
    flex: 1,
  },
  pageWrapper: {
    flex: 1,
    height: '100%',
    overflow: 'hidden',
  },
  dockOuter: {
    position: 'absolute',
    left: 16,
    right: 16,
    alignItems: 'center',
  },
  bottomTabBar: {
    width: '100%',
    maxWidth: 440,
    height: 62,
    borderRadius: 31,
    paddingHorizontal: 6,
    paddingVertical: 5,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(255, 255, 255, 0.86)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.96)',
    ...(Platform.OS === 'ios'
      ? {
          shadowColor: '#0F172A',
          shadowOffset: { width: 0, height: 12 },
          shadowOpacity: 0.12,
          shadowRadius: 26,
        }
      : {}),
  },
  tabBtn: {
    flex: 1,
    height: '100%',
    borderRadius: 25,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  tabBtnActive: {
    backgroundColor: 'rgba(0, 122, 255, 0.12)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(0, 122, 255, 0.20)',
  },
  tabLabel: {
    fontSize: 10,
    letterSpacing: 0.1,
  },
});
