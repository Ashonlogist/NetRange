import React from 'react';
import { StyleSheet, Text, View, Pressable } from 'react-native';
import { Tabs } from 'expo-router';
import { theme } from '@/lib/theme';
import { ScanProvider } from '@/components/ScanProvider';

/** Bottom tab bar from the design board: Map · Scan · Settings. */
function BottomNav({ state, descriptors, navigation }: any) {
  return (
    <View style={styles.nav}>
      {state.routes.map((route: any, index: number) => {
        const active = state.index === index;
        const label = route.name === 'map' ? 'Map' : route.name === 'scan' ? 'Scan' : 'Settings';
        return (
          <Pressable
            key={route.key}
            onPress={() => {
              const isFocused = state.index === index;
              if (!isFocused) navigation.navigate(route.name);
            }}
            style={[styles.tab, active && styles.tabActive]}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityState={{ selected: active }}
          >
            <Text style={[styles.tabText, active && styles.tabTextActive]}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export default function TabsLayout() {
  return (
    <ScanProvider>
      <Tabs
        screenOptions={{ headerShown: false }}
        tabBar={props => <BottomNav {...props} />}
      >
        <Tabs.Screen name="map" options={{ title: 'Map' }} />
        <Tabs.Screen name="scan" options={{ title: 'Scan' }} />
        <Tabs.Screen name="settings" options={{ title: 'Settings' }} />
      </Tabs>
    </ScanProvider>
  );
}

const styles = StyleSheet.create({
  nav: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    backgroundColor: theme.surface,
    borderTopWidth: 1,
    borderTopColor: theme.border,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  tab: {
    minHeight: 44,
    minWidth: 96,
    paddingHorizontal: 22,
    borderRadius: theme.radius,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabActive: { backgroundColor: theme.primarySoft },
  tabText: { fontWeight: '600', color: theme.muted, fontSize: 15 },
  tabTextActive: { color: theme.primary },
});
