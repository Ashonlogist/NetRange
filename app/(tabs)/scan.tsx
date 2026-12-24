import React, { useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, TextInput, View, Pressable } from 'react-native';
import { useRouter } from 'expo-router';
import { PrimaryButton, GhostButton, Segmented, SignalValue } from '@/components/UI';
import { useScan } from '@/components/ScanProvider';
import { useApp } from '@/components/Providers';
import { theme, formatDbm, signalBand } from '@/lib/theme';

export default function ScanTab() {
  const scan = useScan();
  const { isOnline } = useApp();
  const router = useRouter();
  const [search, setSearch] = useState('');

  const connected = scan.wifiNetworks.find(n => n.isConnected);
  const heroDbm = connected?.strength ?? scan.cellularInfo?.signalDbm;
  const heroName = connected?.ssid ?? scan.cellularInfo?.carrier;

  if (!isOnline) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyTitle}>You are offline</Text>
        <Text style={styles.emptyDesc}>Check your connection, then try again.</Text>
        <PrimaryButton title="Retry" onPress={() => scan.loadNetworks()} />
      </View>
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={{ paddingBottom: 24 }}>
      {/* Hero: strongest current reading (design board's Scan header). */}
      <View style={styles.hero}>
        <Text style={styles.heroDbm}>{heroDbm != null ? `${Math.round(heroDbm)} dBm` : '—'}</Text>
        <Text style={styles.heroSub}>
          {heroName ? `${heroName} · ${heroDbm != null ? signalBand(heroDbm).toLowerCase() : 'no signal'}` : 'No network reading yet'}
          {connected ? ' (sample)' : ''}
        </Text>
        <PrimaryButton title={scan.scanning ? 'Scanning…' : 'Scan now'} onPress={scan.loadNetworks} disabled={scan.scanning} loading={scan.scanning} />
      </View>

      {scan.error ? <Text style={styles.error}>{scan.error}</Text> : null}

      {scan.wifiNetworks.length === 0 && !scan.scanning && (
        <View style={styles.empty}>
          <Text style={styles.emptyTitle}>No scans yet</Text>
          <Text style={styles.emptyDesc}>Walk around and take your first reading to start the map.</Text>
          <PrimaryButton title="Scan now" onPress={scan.loadNetworks} />
        </View>
      )}

      <View style={{ paddingHorizontal: 20 }}>
        {scan.wifiNetworks.map(net => (
          <Pressable
            key={`${net.bssid}-${net.ssid}`}
            onPress={() => scan.setTargetSsid(net.ssid)}
            style={[styles.row, scan.targetSsid === net.ssid && styles.rowSelected]}
          >
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle}>{net.ssid}</Text>
              <Text style={styles.rowSub}>Ch {net.channel ?? '?'} · {net.isConnected ? 'connected' : 'available'}</Text>
            </View>
            <SignalValue dbm={net.strength} />
          </Pressable>
        ))}

        {scan.cellularInfo && (
          <Pressable
            onPress={() => scan.setTargetSsid(scan.cellularInfo!.carrier)}
            style={[styles.row, scan.targetSsid === scan.cellularInfo.carrier && styles.rowSelected]}
          >
            <View style={{ flex: 1 }}>
              <Text style={styles.rowTitle}>{scan.cellularInfo.carrier}</Text>
              <Text style={styles.rowSub}>
                {scan.cellularInfo.simSlot != null ? `SIM${scan.cellularInfo.simSlot + 1} · ` : ''}cellular
                {scan.cellularInfo.carrierNumeric ? ` · PLMN ${scan.cellularInfo.carrierNumeric}` : ''}
              </Text>
            </View>
            <SignalValue dbm={scan.cellularInfo.signalDbm} />
          </Pressable>
        )}

        <View style={styles.actions}>
          <GhostButton title={scan.saving ? 'Saving…' : 'Save'} onPress={scan.saveScan} disabled={scan.saving || !scan.targetSsid} loading={scan.saving} style={{ flex: 1 }} />
          <PrimaryButton title={scan.generating ? 'Loading…' : 'Generate map'} onPress={scan.generateCoverage} disabled={scan.generating || !scan.targetSsid} loading={scan.generating} style={{ flex: 1 }} />
        </View>

        <TextInput
          value={search}
          onChangeText={setSearch}
          placeholder="Search a place"
          placeholderTextColor={theme.muted}
          style={styles.search}
        />
        <Text style={styles.meta}>
          Cellular: {scan.cellularInfo ? `${scan.cellularInfo.carrier} · ${scan.cellularInfo.networkType} · ${formatDbm(scan.cellularInfo.signalDbm)}` : '—'}
        </Text>

        <Text style={styles.sectionLabel}>Colour by</Text>
        <Segmented
          options={[{ value: 'signal', label: 'Signal' }, { value: 'speed', label: 'Speed' }]}
          value={scan.coverageMetric}
          onChange={scan.setCoverageMetric}
        />
        <Text style={styles.meta}>Layers: Heatmap · Contours · Mesh · Readings</Text>

        {Platform.OS !== 'web' && (
          <PrimaryButton title="How is this network?" onPress={() => router.push('/rate' as any)} style={{ marginTop: 16 }} />
        )}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.bg },
  hero: { backgroundColor: theme.primarySoft, padding: 28, paddingHorizontal: 20, gap: 12 },
  heroDbm: { fontSize: 56, lineHeight: 58, fontWeight: '700', letterSpacing: -1, color: theme.ink },
  heroSub: { color: theme.muted, fontSize: 15 },
  error: { color: theme.danger, paddingHorizontal: 20, paddingTop: 12 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 32 },
  emptyTitle: { fontSize: 26, fontWeight: '700', color: theme.ink, textAlign: 'center' },
  emptyDesc: { color: theme.muted, textAlign: 'center', lineHeight: 22 },
  row: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12,
    paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: theme.border,
  },
  rowSelected: { backgroundColor: theme.primarySoft },
  rowTitle: { fontSize: 15, fontWeight: '700', color: theme.ink },
  rowSub: { fontSize: 13, color: theme.muted, marginTop: 2 },
  actions: { flexDirection: 'row', gap: 10, paddingVertical: 16 },
  search: {
    minHeight: 46, borderWidth: 1, borderColor: theme.border, borderRadius: theme.radius,
    paddingHorizontal: 12, backgroundColor: theme.surface, color: theme.ink, marginBottom: 12,
  },
  meta: { color: theme.muted, fontSize: 13, marginTop: 8 },
  sectionLabel: { fontSize: 14, fontWeight: '600', color: theme.ink, marginTop: 16, marginBottom: 8 },
});
