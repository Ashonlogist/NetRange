import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { ComplaintChips, PrimaryButton, RatingGrid, ScreenTitle, TextField } from '@/components/UI';
import { useScan } from '@/components/ScanProvider';
import { useApp } from '@/components/Providers';
import { theme } from '@/lib/theme';

export default function RateScreen() {
  const scan = useScan();
  const { apiUrl, currentLocation, isOnline } = useApp();
  const router = useRouter();
  const [score, setScore] = useState<number | null>(null);
  const [complaints, setComplaints] = useState<string[]>([]);
  const [comment, setComment] = useState('');
  const [includeLocation, setIncludeLocation] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  const network = scan.targetSsid || scan.cellularInfo?.carrier || '';

  if (!isOnline) {
    return (
      <View style={styles.center}>
        <ScreenTitle size={26}>You are offline</ScreenTitle>
        <Text style={styles.body}>Check your connection, then try again.</Text>
        <PrimaryButton title="Retry" onPress={scan.loadNetworks} />
      </View>
    );
  }

  const send = async () => {
    if (!score || !network) return;
    setBusy(true);
    setResult(null);
    try {
      const res = await fetch(`${apiUrl}/api/ratings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          network,
          score,
          complaints,
          comment: comment.trim(),
          include_location: includeLocation && !!currentLocation,
          lat: includeLocation && currentLocation ? currentLocation.latitude : undefined,
          lon: includeLocation && currentLocation ? currentLocation.longitude : undefined,
        }),
      });
      setResult(res.ok
        ? 'Thanks — your anonymous report was recorded.'
        : `Could not send the report (server ${res.status}). Try again later.`);
    } catch {
      setResult('Could not reach the server. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={{ padding: 20, paddingBottom: 32, gap: 16 }}>
      <ScreenTitle size={24}>How is {network || 'this network'} here?</ScreenTitle>
      <Text style={styles.label}>Rate it from 1 to 10</Text>
      <RatingGrid value={score} onChange={setScore} />
      <ComplaintChips
        selected={complaints}
        onToggle={c => setComplaints(prev => (prev.includes(c) ? prev.filter(x => x !== c) : [...prev, c]))}
      />
      <TextField label="Comment (optional)" value={comment} onChangeText={setComment} />
      <Pressable
        onPress={() => setIncludeLocation(v => !v)}
        style={styles.checkRow}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: includeLocation }}
      >
        <View style={[styles.box, includeLocation && styles.boxChecked]}>
          {includeLocation ? <Text style={styles.tick}>✓</Text> : null}
        </View>
        <Text style={styles.checkText}>Include my approximate location</Text>
      </Pressable>
      <Text style={styles.note}>Anonymous: no name or account.</Text>
      <PrimaryButton title="Send report" onPress={send} disabled={!score || !network} loading={busy} />
      {result ? <Text style={styles.note}>{result}</Text> : null}
      <PrimaryButton title="Back" onPress={() => router.back()} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.bg },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 32, backgroundColor: theme.bg },
  body: { color: theme.muted, lineHeight: 22, textAlign: 'center' },
  label: { fontWeight: '600', color: theme.ink },
  note: { color: theme.muted, fontSize: 13 },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  box: {
    width: 22, height: 22, borderRadius: 6, borderWidth: 1, borderColor: theme.border,
    backgroundColor: theme.surface, alignItems: 'center', justifyContent: 'center',
  },
  boxChecked: { backgroundColor: theme.primary, borderColor: theme.primary },
  tick: { color: '#fff', fontWeight: '700' },
  checkText: { color: theme.ink, fontSize: 15 },
});
