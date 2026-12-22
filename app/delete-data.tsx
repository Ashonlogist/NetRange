import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { PrimaryButton, ScreenTitle } from '@/components/UI';
import { useApp } from '@/components/Providers';
import { deleteMyData } from '@/lib/deviceAuth';
import { theme } from '@/lib/theme';

export default function DeleteDataScreen() {
  const { apiUrl, deviceId } = useApp();
  const router = useRouter();
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  const handleDelete = async () => {
    setBusy(true);
    setResult(null);
    try {
      const res = await deleteMyData(apiUrl, deviceId);
      if (!res.ok) {
        setResult(res.status === 401
          ? 'This device is not registered yet. Reopen the app, then try again.'
          : `Delete failed (server ${res.status}). Try again later.`);
        return;
      }
      const data = await res.json();
      setResult(`Deleted ${data.deleted ?? 0} reading${data.deleted === 1 ? '' : 's'} from this device.`);
    } catch {
      setResult('Could not reach the server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.container}>
      <ScreenTitle size={26}>Delete my data</ScreenTitle>
      <Text style={styles.body}>
        Removes the readings this device has contributed. This cannot be undone.
      </Text>
      <Pressable onPress={() => setUnderstood(v => !v)} style={styles.check} accessibilityRole="checkbox" accessibilityState={{ checked: understood }}>
        <View style={[styles.box, understood && styles.boxChecked]}>
          {understood ? <Text style={styles.tick}>✓</Text> : null}
        </View>
        <Text style={styles.checkText}>I understand</Text>
      </Pressable>
      <PrimaryButton title="Delete my data" onPress={handleDelete} disabled={!understood} loading={busy} />
      {result ? <Text style={styles.result}>{result}</Text> : null}
      <Pressable onPress={() => router.back()} style={{ marginTop: 8 }}>
        <Text style={styles.back}>Back</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, padding: 32, backgroundColor: theme.bg },
  body: { color: theme.muted, lineHeight: 22, textAlign: 'center' },
  check: { flexDirection: 'row', alignItems: 'center', gap: 10, alignSelf: 'flex-start' },
  box: {
    width: 22, height: 22, borderRadius: 6, borderWidth: 1, borderColor: theme.border,
    backgroundColor: theme.surface, alignItems: 'center', justifyContent: 'center',
  },
  boxChecked: { backgroundColor: theme.primary, borderColor: theme.primary },
  tick: { color: '#fff', fontWeight: '700' },
  checkText: { fontSize: 15, color: theme.ink },
  result: { color: theme.ink, textAlign: 'center', lineHeight: 20 },
  back: { color: theme.muted, fontWeight: '600' },
});
