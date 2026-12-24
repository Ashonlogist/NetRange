import React from 'react';
import { ActivityIndicator, Linking, StyleSheet, Text, View } from 'react-native';
import { MapWebView } from '@/components/MapWebView';
import { PrimaryButton, SignalLegend, EmptyState } from '@/components/UI';
import { useScan } from '@/components/ScanProvider';
import { useApp } from '@/components/Providers';
import { theme, formatDbm } from '@/lib/theme';

export default function MapTab() {
  const scan = useScan();
  const { isOnline, currentLocation } = useApp();
  const connected = scan.wifiNetworks.find(n => n.isConnected) || null;

  if (!isOnline) {
    return (
      <EmptyState
        title="You are offline"
        description="Check your connection, then try again."
        actionTitle="Retry"
        onAction={() => scan.retryMap()}
      />
    );
  }

  if (scan.locationDenied && !currentLocation) {
    return (
      <EmptyState
        title="Location is off"
        description="NetRange needs location to place readings on the map. Phone permission is also needed to identify each SIM."
        actionTitle="Open app settings"
        onAction={() => Linking.openSettings()}
      />
    );
  }

  return (
    <View style={styles.container}>
      <MapWebView
        ref={scan.mapRef}
        source={{ uri: scan.mapUrl }}
        style={styles.web}
        javaScriptEnabled
        domStorageEnabled
        onError={(e) => {
          // navigationFailure is not a hard load failure -- the main frame
          // failing is. The renderError card handles the main-frame case.
          const navFailure = e.nativeEvent as unknown as { navigationFailure?: boolean };
          if (navFailure?.navigationFailure) return;
        }}
        renderLoading={() => (
          <View style={styles.state}>
            <ActivityIndicator size="large" color={theme.primary} />
            <Text style={styles.stateText}>Loading map…</Text>
          </View>
        )}
        renderError={() => (
          <View style={styles.state}>
            <Text style={styles.stateTitle}>Map unavailable</Text>
            <Text style={styles.stateText}>The map could not load.</Text>
            <PrimaryButton title="Retry" onPress={scan.retryMap} style={{ marginTop: 12 }} />
          </View>
        )}
      />

      {connected && (
        <View style={styles.banner} pointerEvents="none">
          <Text style={styles.bannerTitle}>{connected.ssid}</Text>
          <Text style={styles.bannerSub}>
            Connected now: {formatDbm(connected.strength)} · GPS on
          </Text>
        </View>
      )}

      {!scan.hasScans && !connected && (
        <View style={styles.emptyBanner}>
          <Text style={styles.bannerTitle}>No scans yet</Text>
          <Text style={styles.bannerSub}>Walk around and take your first reading to start the map.</Text>
        </View>
      )}

      <View style={styles.legendCard} pointerEvents="none">
        <SignalLegend />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.bg },
  web: { flex: 1 },
  banner: {
    position: 'absolute', left: 16, right: 16, top: 16,
    backgroundColor: theme.surface, borderRadius: theme.radiusLg,
    paddingHorizontal: 16, paddingVertical: 14,
    shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 16, shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  bannerTitle: { fontSize: 18, fontWeight: '700', color: theme.ink },
  bannerSub: { color: theme.muted, fontSize: 13, marginTop: 2 },
  emptyBanner: {
    position: 'absolute', left: 16, right: 16, top: 16,
    backgroundColor: theme.surface, borderRadius: theme.radiusLg,
    paddingHorizontal: 16, paddingVertical: 14,
    shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 16, shadowOffset: { width: 0, height: 4 },
    elevation: 4,
  },
  legendCard: {
    position: 'absolute', left: 16, right: 16, bottom: 16,
    backgroundColor: theme.surface, borderRadius: theme.radiusLg,
    paddingHorizontal: 16, paddingVertical: 14,
    shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 16, shadowOffset: { width: 0, height: 4 },
    elevation: 4,
    flexDirection: 'row', justifyContent: 'space-between',
  },
  state: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 },
  stateTitle: { color: theme.ink, fontSize: 18, fontWeight: '700' },
  stateText: { color: theme.muted, fontSize: 14, textAlign: 'center' },
});
