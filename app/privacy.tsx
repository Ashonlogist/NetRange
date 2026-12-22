import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { PrimaryButton, ScreenTitle } from '@/components/UI';
import { useScan } from '@/components/ScanProvider';
import { theme } from '@/lib/theme';

export default function PrivacyScreen() {
  const router = useRouter();
  const scan = useScan();

  return (
    <ScrollView style={styles.container} contentContainerStyle={{ padding: 28, paddingBottom: 32 }}>
      <View style={{ justifyContent: 'center', gap: 14 }}>
        <ScreenTitle size={28}>Data &amp; Privacy Notice</ScreenTitle>
        <Text style={styles.body}>
          NetRange collects anonymized, aggregated coverage data (signal strength, network name,
          and approximate location) to build a public coverage map. This data may be shared or sold
          in aggregated form to third parties such as telecom providers and urban planners. Your
          individual location is never identified — only area-level averages from 3+ contributors
          are published.
        </Text>
        <Text style={styles.body}>
          Background scanning runs passively while you move. You can disable it in Settings at any time.
        </Text>
        <PrimaryButton
          title="I Understand"
          onPress={async () => { await scan.acceptDisclosure(); router.back(); }}
        />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.bg },
  body: { color: theme.ink, lineHeight: 24, fontSize: 15 },
});
