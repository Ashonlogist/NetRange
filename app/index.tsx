import { Redirect } from 'expo-router';

/**
 * Root route. There is no home screen of its own -- the app opens on the
 * Map tab. Without this file Expo Router has no route matching `/` and
 * renders its unmatched-route page, even though the (tabs) group exists.
 */
export default function Index() {
  return <Redirect href="/map" />;
}
