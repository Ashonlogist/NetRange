import * as NativeSecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

function webStorageAvailable(): boolean {
  return typeof localStorage !== 'undefined';
}

export async function getItemAsync(key: string): Promise<string | null> {
  if (Platform.OS === 'web') {
    if (!webStorageAvailable()) return null;
    return localStorage.getItem(key);
  }
  return NativeSecureStore.getItemAsync(key);
}

export async function setItemAsync(key: string, value: string): Promise<void> {
  if (Platform.OS === 'web') {
    if (!webStorageAvailable()) return;
    localStorage.setItem(key, value);
    return;
  }
  await NativeSecureStore.setItemAsync(key, value);
}

export async function deleteItemAsync(key: string): Promise<void> {
  if (Platform.OS === 'web') {
    if (!webStorageAvailable()) return;
    localStorage.removeItem(key);
    return;
  }
  await NativeSecureStore.deleteItemAsync(key);
}
