import { Stack } from 'expo-router';
import { Providers } from '@/components/Providers';
import { UpdaterProvider } from '@/components/Updater';
import { StatusBar } from 'expo-status-bar';

export default function RootLayout() {
  return (
    <Providers>
      <UpdaterProvider>
        <Stack screenOptions={{ headerShown: false }}>
          <Stack.Screen name="(tabs)" options={{ title: 'NetRange' }} />
          <Stack.Screen name="cellular" options={{ title: 'Cellular' }} />
          <Stack.Screen name="privacy" options={{ title: 'Privacy' }} />
          <Stack.Screen name="delete-data" options={{ title: 'Delete my data' }} />
          <Stack.Screen name="rate" options={{ title: 'Rate this network' }} />
          <Stack.Screen name="reviews" options={{ title: 'What people say' }} />
          <Stack.Screen name="sitemap" options={{ title: 'Sitemap' }} />
        </Stack>
        <StatusBar style="dark" backgroundColor="#f9fafb" />
      </UpdaterProvider>
    </Providers>
  );
}
