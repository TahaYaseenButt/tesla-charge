import React from 'react';
import { Tabs, TabList, TabTrigger, TabSlot, TabListProps } from 'expo-router/ui';
import { Pressable, View, Text, StyleSheet } from 'react-native';
import { MaxContentWidth, UI } from '@/constants/theme';

export default function AppTabs() {
  return (
    <Tabs>
      <TabSlot style={{ height: '100%' }} />
      <TabList asChild>
        <CustomTabList>
          <TabTrigger name="home" href="/" asChild>
            <TabButton>Home</TabButton>
          </TabTrigger>
          <TabTrigger name="control" href="/control" asChild>
            <TabButton>Control</TabButton>
          </TabTrigger>
          <TabTrigger name="history" href="/history" asChild>
            <TabButton>History</TabButton>
          </TabTrigger>
          <TabTrigger name="revenue" href="/revenue" asChild>
            <TabButton>Revenue</TabButton>
          </TabTrigger>
          <TabTrigger name="settings" href="/settings" asChild>
            <TabButton>Settings</TabButton>
          </TabTrigger>
        </CustomTabList>
      </TabList>
    </Tabs>
  );
}

export const TabButton = React.forwardRef<any, any>(
  ({ children, isFocused, ...props }: any, ref: any) => {
    return (
      <Pressable ref={ref} {...props} style={({ pressed }: any) => pressed && styles.pressed}>
        <View style={[styles.tabButtonView, isFocused && styles.tabButtonActive]}>
          <Text style={[styles.tabText, isFocused && styles.tabTextActive]}>
            {children}
          </Text>
        </View>
      </Pressable>
    );
  }
);

export function CustomTabList(props: TabListProps) {
  return (
    <View {...props} style={styles.tabListContainer}>
      <View style={styles.innerContainer}>{props.children}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  tabListContainer: {
    position: 'absolute',
    bottom: 0,
    width: '100%',
    backgroundColor: UI.bg,
    borderTopWidth: UI.hairline,
    borderTopColor: UI.border,
    paddingVertical: 8,
    paddingHorizontal: 16,
    justifyContent: 'center',
    alignItems: 'center',
  },
  innerContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    width: '100%',
    maxWidth: MaxContentWidth,
  },
  pressed: {
    opacity: 0.6,
  },
  tabButtonView: {
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderRadius: UI.pill,
  },
  tabButtonActive: {
    backgroundColor: UI.surface,
  },
  tabText: {
    fontSize: 13,
    fontWeight: '500',
    color: UI.subtext,
  },
  tabTextActive: {
    fontWeight: '700',
    color: UI.text,
  },
});
