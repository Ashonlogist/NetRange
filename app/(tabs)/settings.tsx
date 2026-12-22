import React, { useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { PrimaryButton, GhostButton, Row, ScreenTitle, TextField } from '@/components/UI';
import { useScan } from '@/components/ScanProvider';
import { useApp } from '@/components/Providers';
import { useUpdater } from '@/components/Updater';
import { theme } from '@/lib/theme';

export default function SettingsTab() {
  const scan = useScan();
  const { apiUrl, setApiUrl, deviceId } = useApp();
  const updater = useUpdater();
  const router = useRouter();
  const [apiDraft, setApiDraft] = useState(apiUrl);
  const [carrierDraft, setCarrierDraft] = useState(scan.carrierOverride);

  // The board's Settings row reads "Background scanning — Off / Set up".
  // Show the real state instead of a canned label: Active means running.
  const bgSub = scan.bgScan?.state === 'active' ? 'Active' : 'Off';

  return (
    <ScrollView style={styles.container} contentContainerStyle={{ padding: 20, paddingBottom: 32 }}>
      <ScreenTitle>Settings</ScreenTitle>

      <View style={{ marginTop: 8 }}>
        <Row
          title="Carrier name"
          sub={carrierDraft ? 'Label only — renaming cannot misfile data' : 'Label only'}
          action="Edit"
          onPress={() => router.push('/cellular' as any)}
        />
        <Row
          title="Background scanning"
          sub={bgSub}
          action={scan.bgScan?.state === 'active' ? 'Re-check' : 'Set up'}
          onPress={() => {
            if (scan.bgScan?.state === 'active') void scan.refreshBgScan();
            else void scan.handleBgScanAction();
          }}
        />
        <Row
          title="Phone permission"
          sub={scan.phonePerm === 'granted' ? 'Granted — identifies SIM' : 'Identifies SIM'}
          action={scan.phonePerm === 'granted' ? 'Granted' : 'Grant'}
          onPress={() => { if (scan.phonePerm !== 'granted') void scan.requestPhone(); }}
        />
        <Row
          title="Backend URL"
          sub={apiUrl}
          action="Edit"
          onPress={() => { /* handled by the editable field below */ }}
        />
        <Row
          title="App version"
          sub={`Installed ${updater.currentVersion}`}
          action="Check"
          onPress={() => updater.checkForUpdates(false)}
        />
        <Row
          title="Privacy"
          sub="What a scan records"
          action="View"
          onPress={() => router.push('/privacy' as any)}
        />
        <Row title="What people say" sub="Networks near you" action="View" onPress={() => router.push('/reviews' as any)} />
        <Row title="Delete my data" sub="Removes this device's readings" action="View" onPress={() => router.push('/delete-data' as any)} />
      </View>

      {Platform.OS !== 'web' && (
        <>
          <TextField
            label="Backend URL"
            value={apiDraft}
            onChangeText={setApiDraft}
            placeholder="https://netrange.ashonlogist.website"
            keyboardType="url"
            autoCapitalize="none"
            style={{ marginTop: 20 }}
          />
          <PrimaryButton
            title="Save backend URL"
            onPress={() => setApiUrl(apiDraft.trim().replace(/\/+$/, ''))}
            style={{ marginTop: 12 }}
          />

          <TextField
            label="Carrier name (label only)"
            value={carrierDraft}
            onChangeText={(v) => { setCarrierDraft(v); scan.setCarrierOverride(v); }}
            placeholder={scan.cellularInfo?.carrier || 'e.g. Telecel'}
            style={{ marginTop: 20 }}
          />
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
            <PrimaryButton title="Save carrier" onPress={scan.saveCarrierOverride} style={{ flex: 1 }} />
            <GhostButton title="Clear" onPress={scan.clearCarrierOverride} style={{ flex: 1 }} />
          </View>

          <Text style={styles.hint}>
            {scan.cellularInfo
              ? `Detected from the network: ${scan.cellularInfo.carrier}${scan.cellularInfo.carrierNumeric ? ` (PLMN ${scan.cellularInfo.carrierNumeric})` : ''}. Leave empty to use it.`
              : 'Waiting for a cellular reading from the network.'}
          </Text>

          {updater.updateInfo && updater.updateInfo.version !== updater.currentVersion ? (
            <Text style={styles.hint}>Latest: {updater.updateInfo.version} — tap Check to update.</Text>
          ) : null}
          <Text style={styles.hint}>Device ID: {deviceId || 'unknown'}</Text>
        </>
      )}

      {scan.showDisclosure && (
        <PrimaryButton title="Review privacy notice" onPress={() => router.push('/privacy' as any)} style={{ marginTop: 20 }} />
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.bg },
  hint: { color: theme.muted, fontSize: 13, lineHeight: 19, marginTop: 12 },
});
