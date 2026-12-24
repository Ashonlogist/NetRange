import React from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { useRouter } from 'expo-router';
import { Row, ScreenTitle } from '@/components/UI';
import { theme } from '@/lib/theme';

const PAGES: { title: string; sub: string; href: string }[] = [
  { title: 'Map', sub: 'Coverage map and your current connection', href: '/map' },
  { title: 'Scan', sub: 'Scan WiFi and cellular networks at your location', href: '/scan' },
  { title: 'Settings', sub: 'Carrier, background scanning, and backend URL', href: '/settings' },
  { title: 'Cellular', sub: 'SIM cards and the network colour map', href: '/cellular' },
  { title: 'Privacy', sub: 'What NetRange collects and shares', href: '/privacy' },
  { title: 'Delete my data', sub: 'Remove every scan from this device', href: '/delete-data' },
  { title: 'Rate this network', sub: 'Report how a network performs here', href: '/rate' },
  { title: 'What people say', sub: 'Published network ratings (3+ reports)', href: '/reviews' },
];

export default function SitemapScreen() {
  const router = useRouter();

  return (
    <ScrollView style={styles.container} contentContainerStyle={{ padding: 28, paddingBottom: 32, gap: 8 }}>
      <ScreenTitle size={28}>Sitemap</ScreenTitle>
      <Text style={styles.intro}>Every page in the NetRange app.</Text>
      {PAGES.map(page => (
        <Row
          key={page.href}
          title={page.title}
          sub={page.sub}
          action="›"
          onPress={() => router.push(page.href as never)}
        />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.bg },
  intro: { color: theme.muted, fontSize: 15, lineHeight: 22, marginBottom: 16 },
});
