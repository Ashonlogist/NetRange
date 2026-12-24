import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { GhostButton, PrimaryButton, Row, ScreenTitle, Segmented, SignalValue } from '@/components/UI';
import { useScan } from '@/components/ScanProvider';
import { theme, formatDbm } from '@/lib/theme';

export default function CellularScreen() {
  const scan = useScan();
  const router = useRouter();

  return (
    <ScrollView style={styles.container} contentContainerStyle={{ padding: 20, paddingBottom: 32 }}>
      <ScreenTitle size={28}>Cellular</ScreenTitle>
      <Text style={styles.sub}>Which SIM is in use?</Text>

      {scan.sims.length === 0 && (
        <Text style={styles.hint}>
          {scan.phonePerm === 'granted'
            ? 'No SIM information available on this device.'
            : 'Grant the Phone permission to identify each SIM.'}
        </Text>
      )}

      {scan.sims.map(sim => {
        const chosen = scan.preferredSubId === null
          ? sim.subscriptionId === scan.cellularInfo?.subscriptionId
          : scan.preferredSubId === sim.subscriptionId;
        return (
          <Pressable
            key={sim.subscriptionId}
            onPress={() => void scan.selectSim(chosen && scan.preferredSubId !== null ? null : sim.subscriptionId)}
            style={[styles.simCard, chosen && styles.simCardChosen]}
          >
            <View style={styles.simTop}>
              <Text style={styles.simTitle}>{sim.carrierName || 'Unknown carrier'} · SIM{sim.simSlot + 1}</Text>
              {sim.signalDbm != null ? <SignalValue dbm={sim.signalDbm} /> : <Text style={styles.simDbm}>—</Text>}
            </View>
            <Text style={styles.simSub}>
              {sim.networkType || 'Network unknown'}
              {sim.carrierNumeric ? ` · PLMN ${sim.carrierNumeric}` : ''}
              {chosen && scan.preferredSubId === null ? '\nConnected · Online · Android default' : ''}
              {chosen && scan.preferredSubId !== null ? '\nPinned — scans use this SIM' : ''}
              {!chosen ? '\nTap to scan with this SIM' : ''}
            </Text>
          </Pressable>
        );
      })}

      <Row
        title="Phone permission"
        sub={scan.phonePerm === 'granted' ? 'Granted' : 'Needed to identify each SIM'}
        action={scan.phonePerm === 'granted' ? 'Granted' : 'Grant'}
        onPress={() => { if (scan.phonePerm !== 'granted') void scan.requestPhone(); }}
      />
      <Row title="Carrier name" sub="Renames the label only" action="Edit"
        onPress={() => router.push('/(tabs)/settings' as any)} />
      <Text style={styles.sectionLabel}>Colour map by</Text>
      <Segmented
        options={[{ value: 'signal', label: 'Signal' }, { value: 'speed', label: 'Speed' }]}
        value={scan.coverageMetric}
        onChange={scan.setCoverageMetric}
      />
      <PrimaryButton
        title="Use as target"
        onPress={() => {
          if (scan.cellularInfo) scan.setTargetSsid(scan.cellularInfo.carrier);
          router.push('/(tabs)/scan' as any);
        }}
        style={{ marginTop: 16 }}
      />
      <Text style={styles.hint}>
        {scan.cellularInfo
          ? `Current reading: ${scan.cellularInfo.carrier} · ${scan.cellularInfo.networkType} · ${formatDbm(scan.cellularInfo.signalDbm)}`
          : 'No cellular reading yet. Grant the Phone permission and scan.'}
      </Text>
      <GhostButton title="Back to Scan" onPress={() => router.back()} style={{ marginTop: 12 }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.bg },
  sub: { color: theme.muted, marginTop: 8 },
  hint: { color: theme.muted, fontSize: 13, lineHeight: 19, marginTop: 12 },
  simCard: {
    backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border,
    borderRadius: theme.radius, padding: 14, marginTop: 12,
  },
  simCardChosen: { borderColor: theme.primary, backgroundColor: theme.primarySoft },
  simTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  simTitle: { fontWeight: '700', color: theme.ink },
  simDbm: { fontSize: 18, fontWeight: '700', color: theme.ink },
  simSub: { color: theme.muted, fontSize: 13, marginTop: 4, lineHeight: 18 },
  sectionLabel: { fontSize: 14, fontWeight: '600', color: theme.ink, marginTop: 20, marginBottom: 8 },
});
