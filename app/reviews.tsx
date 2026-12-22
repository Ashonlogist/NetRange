import React, { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { PrimaryButton, Row, ScreenTitle } from '@/components/UI';
import { useApp } from '@/components/Providers';
import { theme } from '@/lib/theme';

interface NetworkSummary {
  network: string;
  average: number;
  report_count: number;
  top_complaint: string | null;
}

export default function ReviewsScreen() {
  const { apiUrl } = useApp();
  const router = useRouter();
  const [networks, setNetworks] = useState<NetworkSummary[]>([]);
  const [hidden, setHidden] = useState<{ network: string; report_count: number }[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setRefreshing(true);
    setError('');
    try {
      const res = await fetch(`${apiUrl}/api/ratings/summary`);
      if (!res.ok) throw new Error(`Server ${res.status}`);
      const data = await res.json();
      setNetworks(data.networks ?? []);
      setHidden(data.hidden ?? []);
    } catch {
      setError('Could not load ratings. Check your connection and pull to refresh.');
    } finally {
      setRefreshing(false);
    }
  }, [apiUrl]);

  useEffect(() => { void load(); }, [load]);

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={{ padding: 20, paddingBottom: 32 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={load} tintColor={theme.primary} />}
    >
      <ScreenTitle size={28}>Networks near you</ScreenTitle>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {networks.length === 0 && hidden.length === 0 && !error ? (
        <Text style={styles.body}>No ratings yet. Scores appear once 3 or more people report.</Text>
      ) : null}
      <View style={{ marginTop: 8 }}>
        {networks.map(n => (
          <Row
            key={n.network}
            title={n.network}
            sub={`${n.report_count} reports · mostly “${n.top_complaint ?? '—'}”`}
            action={`${n.average.toFixed(1)}/10`}
          />
        ))}
        {hidden.map(h => (
          <Row key={h.network} title={h.network} sub="Fewer than 3 people" action="Hidden" />
        ))}
      </View>
      <Text style={styles.body}>Scores appear once 3 or more people report.</Text>
      <PrimaryButton title="Rate a network" onPress={() => router.push('/rate' as any)} style={{ marginTop: 16 }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.bg },
  body: { color: theme.muted, lineHeight: 22, marginTop: 12 },
  error: { color: theme.danger, marginTop: 12 },
});
