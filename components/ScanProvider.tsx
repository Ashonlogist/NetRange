/**
 * Shared scan state for the Map / Scan / Settings tabs.
 *
 * This is the logic that used to live in the single 1,300-line app/index.tsx,
 * lifted into one provider so the three design-board tabs render the same
 * reading instead of each re-scanning. The behaviours are preserved from
 * that screen: permission states are reported, not assumed; a pinned SIM is
 * honoured; generate-coverage explains *why* a map is empty from the real
 * permission state; and a failed map load only fires on main-frame errors.
 */

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Linking, Platform } from 'react-native';
import * as Location from 'expo-location';
import { useApp } from '@/components/Providers';
import type { MapHandle } from '@/components/MapWebView';
import * as SecureStore from '@/lib/storage';
import { postScan, fetchMesh, fetchHeatmap } from '@/lib/api';
import {
  readCellular,
  requestPhonePermission,
  getPhonePermissionState,
  listSubscriptions,
  type PhonePermState,
  type NativeSubscription,
} from '@/lib/cellular';
import {
  registerBackgroundScan,
  getBackgroundScanStatus,
  type BackgroundScanState,
} from '@/lib/backgroundTask';

export interface WifiNetwork {
  ssid: string;
  bssid: string;
  /** dBm when the OS reported one; omitted (not guessed) otherwise. */
  strength?: number;
  frequency?: number;
  channel?: number;
  isConnected: boolean;
}

export interface CellularInfo {
  carrier: string;
  signalDbm?: number;
  networkType: string;
  isConnected: boolean;
  simSlot?: number;
  subscriptionId?: number;
  overridden?: boolean;
  carrierNumeric?: string;
}

interface ScanContextValue {
  wifiNetworks: WifiNetwork[];
  cellularInfo: CellularInfo | null;
  targetSsid: string;
  setTargetSsid: (ssid: string) => void;
  scanning: boolean;
  saving: boolean;
  generating: boolean;
  error: string;
  locationDenied: boolean;
  hasScans: boolean;
  coverageMetric: 'speed' | 'signal';
  setCoverageMetric: (m: 'speed' | 'signal') => void;
  phonePerm: PhonePermState;
  phoneBusy: boolean;
  sims: NativeSubscription[];
  preferredSubId: number | null;
  carrierOverride: string;
  setCarrierOverride: (v: string) => void;
  saveCarrierOverride: () => Promise<void>;
  clearCarrierOverride: () => Promise<void>;
  bgScan: { state: BackgroundScanState; canAskAgain: boolean } | null;
  bgBusy: boolean;
  refreshBgScan: () => Promise<void>;
  handleBgScanAction: () => Promise<void>;
  loadNetworks: () => Promise<void>;
  refreshLocation: () => Promise<void>;
  saveScan: () => Promise<void>;
  generateCoverage: () => Promise<void>;
  requestPhone: () => Promise<void>;
  selectSim: (subId: number | null) => Promise<void>;
  acceptDisclosure: () => Promise<void>;
  showDisclosure: boolean;
  mapRef: React.RefObject<MapHandle>;
  webError: string | null;
  retryMap: () => void;
  mapUrl: string;
}

const ScanContext = createContext<ScanContextValue | null>(null);

export function ScanProvider({ children }: { children: React.ReactNode }) {
  const { apiUrl, currentLocation, setCurrentLocation, deviceId } = useApp();
  const mapRef = useRef<MapHandle>(null);

  const [wifiNetworks, setWifiNetworks] = useState<WifiNetwork[]>([]);
  const [cellularInfo, setCellularInfo] = useState<CellularInfo | null>(null);
  const [targetSsid, setTargetSsid] = useState('');
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState('');
  const [locationDenied, setLocationDenied] = useState(false);
  const [hasScans, setHasScans] = useState(false);
  const [coverageMetric, setCoverageMetricState] = useState<'speed' | 'signal'>('speed');
  const [phonePerm, setPhonePerm] = useState<PhonePermState>('unknown');
  const [phoneBusy, setPhoneBusy] = useState(false);
  const [sims, setSims] = useState<NativeSubscription[]>([]);
  const [preferredSubId, setPreferredSubId] = useState<number | null>(null);
  const [carrierOverride, setCarrierOverride] = useState('');
  const [bgScan, setBgScan] = useState<{ state: BackgroundScanState; canAskAgain: boolean } | null>(null);
  const [bgBusy, setBgBusy] = useState(false);
  const [showDisclosure, setShowDisclosure] = useState(false);
  const [webError, setWebError] = useState<string | null>(null);

  const refreshPhonePerm = useCallback(async () => {
    const st = await getPhonePermissionState();
    setPhonePerm(st);
    setSims(st === 'granted' ? await listSubscriptions() : []);
  }, []);

  const requestPhone = useCallback(async () => {
    setPhoneBusy(true);
    try {
      const st = await requestPhonePermission();
      setPhonePerm(st);
      if (st === 'granted') setSims(await listSubscriptions());
      else if (st === 'never_ask_again') {
        Alert.alert(
          'Permission blocked',
          'Android has stopped showing the Phone permission prompt for this app.\n\n' +
            'Open NetRange in Settings > Permissions > Phone and allow it, then come back.',
          [{ text: 'Not now', style: 'cancel' }, { text: 'Open settings', onPress: () => Linking.openSettings() }],
        );
      }
    } finally {
      setPhoneBusy(false);
    }
  }, []);

  const refreshBgScan = useCallback(async () => {
    try {
      const s = await getBackgroundScanStatus();
      setBgScan({ state: s.state, canAskAgain: s.canAskAgain });
    } catch { /* status is read-only; a failure just leaves the previous value */ }
  }, []);

  const handleBgScanAction = useCallback(async () => {
    setBgBusy(true);
    try {
      const s = await getBackgroundScanStatus();
      if (s.state === 'active') return;
      if (s.canAskAgain) await registerBackgroundScan();
      else await Linking.openSettings();
      await refreshBgScan();
    } catch {
      Alert.alert('Error', 'Could not update background scanning.');
    } finally {
      setBgBusy(false);
    }
  }, [refreshBgScan]);

  const measureDownloadSpeed = useCallback(async (): Promise<number | null> => {
    try {
      const start = Date.now();
      const resp = await fetch('https://speed.cloudflare.com/__down?bytes=1000000');
      const blob = await resp.blob();
      const elapsed = (Date.now() - start) / 1000;
      if (elapsed < 0.05) return null;
      return parseFloat(((blob.size * 8) / (elapsed * 1000000)).toFixed(2));
    } catch {
      return null;
    }
  }, []);

  const loadNetworks = useCallback(async () => {
    if (Platform.OS === 'web') return;
    setScanning(true);
    setError('');
    setLocationDenied(false);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        setError('Location permission denied.');
        setLocationDenied(true);
        setScanning(false);
        return;
      }
      void requestPhonePermission().then(setPhonePerm);
      let loc: Location.LocationObject;
      try {
        loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      } catch {
        loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      }
      setCurrentLocation(loc.coords);

      let wifi: WifiNetwork[] = [];
      if (Platform.OS === 'android') {
        try {
          const WifiManager = require('react-native-wifi-reborn').default;
          const networks = await WifiManager.loadWifiList();
          const connectedSsid = await WifiManager.getCurrentWifiSSID().catch(() => '');
          // `n.level || 0` turned every unreported reading into 0 (which the
          // server reads as 0% / -100 dBm). Keep strength absent instead.
          wifi = networks
            .map((n: any) => ({
              ssid: n.SSID || 'hidden',
              bssid: n.BSSID || '',
              strength: n.level ?? n.signalStrength,
              frequency: n.frequency,
              channel: n.frequency ? Math.round((n.frequency - 2407) / 5) : undefined,
              isConnected: (n.SSID || '') === connectedSsid,
            }))
            .sort((a: WifiNetwork, b: WifiNetwork) => (b.strength ?? -101) - (a.strength ?? -101));
        } catch (e: any) {
          const msg = e?.message || 'WiFi scan failed';
          if (msg === 'locationServicesOff') setError('Location Services must be ON.');
          else setError(`WiFi: ${msg}`);
        }
      }

      const savedCarrier = await SecureStore.getItemAsync('carrierName').catch(() => null);
      const cellular = await readCellular(carrierOverride || savedCarrier || undefined, preferredSubId);
      setWifiNetworks(wifi);
      setCellularInfo(cellular);
      const connectedWifi = wifi.find(n => n.isConnected);
      if (connectedWifi) setTargetSsid(connectedWifi.ssid);
      else if (cellular?.isConnected) setTargetSsid(cellular.carrier);
    } catch (e: any) {
      setError(e.message || 'Scan failed');
    } finally {
      setScanning(false);
    }
  }, [carrierOverride, preferredSubId, setCurrentLocation]);

  const generateCoverage = useCallback(async () => {
    if (!targetSsid) return Alert.alert('No Target', 'Tap a network first');
    setGenerating(true);
    try {
      const meshData = await fetchMesh(apiUrl, targetSsid);
      if (meshData.triangles && meshData.triangles.length > 0) {
        mapRef.current?.injectJavaScript(`window.renderMeshOnMap(${JSON.stringify(meshData.triangles)}); true;`);
        setHasScans(true);
        Alert.alert('Map Loaded', meshData.triangles.length + ' Delaunay triangles rendered');
        return;
      }
      const hData = await fetchHeatmap(apiUrl, targetSsid);
      if (!hData.points || hData.points.length === 0) {
        const skipped = hData.skipped_no_signal || 0;
        if (skipped > 0 && phonePerm !== 'granted') {
          Alert.alert('No Mappable Data',
            `${skipped} scan${skipped === 1 ? '' : 's'} saved for ${targetSsid}, but none carried a signal reading.\n\n` +
            'Android only reports a cellular signal level once the Phone permission is granted, and this app does not have it' +
            (phonePerm === 'never_ask_again' ? '. Android has stopped prompting for it, so use the Phone permission row in Settings to open settings.'
              : '. Use the Phone permission row in Settings to grant it.') +
            '\n\nScans already saved cannot be repaired -- scan again afterwards.');
        } else if (skipped > 0) {
          Alert.alert('No Signal Reading',
            `The Phone permission is granted, but Android returned no signal level on ${skipped} saved ` +
            `scan${skipped === 1 ? '' : 's'} for ${targetSsid}.\n\nMove to a spot with bars, make sure mobile data is actually on for that SIM, then scan again.`);
        } else {
          Alert.alert('Nothing Saved Yet', `No scans saved for "${targetSsid}" yet. Tap Save at a few different locations first.`);
        }
        return;
      }
      mapRef.current?.injectJavaScript(
        `if (typeof window.renderPointsOnMap === 'function') window.renderPointsOnMap(${JSON.stringify(hData.points)}); true;`);
      setHasScans(true);
      Alert.alert('Map Loaded', hData.points.length + ' scan points rendered');
    } catch (e) {
      Alert.alert('Error', e instanceof Error ? e.message : 'Failed to load coverage');
    } finally {
      setGenerating(false);
    }
  }, [apiUrl, phonePerm, targetSsid]);

  const saveScan = useCallback(async () => {
    if (!targetSsid) return Alert.alert('No Target', 'Tap a network first');
    if (!currentLocation) return Alert.alert('No Location', 'Wait for GPS');
    setSaving(true);
    try {
      const speed = await measureDownloadSpeed();
      const response = await postScan(apiUrl, deviceId, {
        wifi: wifiNetworks, cellular: cellularInfo, location: currentLocation,
        targetSsid, deviceId, timestamp: new Date().toISOString(), download_speed_mbps: speed,
      });
      if (response.status === 401) {
        Alert.alert('Save Failed', 'This device is not authorised to write scans. Reopen the app to register, then try again.');
        return;
      }
      if (!response.ok) {
        Alert.alert('Save Failed', `Server error ${response.status}`);
        return;
      }
      const data = await response.json();
      setHasScans(true);
      Alert.alert('Saved', `${data.count} points saved`);
      await generateCoverage();
    } catch (e) {
      Alert.alert('Save Failed', e instanceof Error ? e.message : 'Network error');
    } finally {
      setSaving(false);
    }
  }, [apiUrl, cellularInfo, currentLocation, deviceId, generateCoverage, measureDownloadSpeed, targetSsid, wifiNetworks]);

  const refreshLocation = useCallback(async () => {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') { setError('Location permission denied.'); setLocationDenied(true); return; }
      const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High });
      setCurrentLocation(loc.coords);
      setLocationDenied(false);
      mapRef.current?.injectJavaScript(`
        (function() {
          if (typeof L !== 'undefined' && typeof map !== 'undefined') {
            if (typeof locMarker !== 'undefined' && locMarker) map.removeLayer(locMarker);
            if (typeof locCircle !== 'undefined' && locCircle) map.removeLayer(locCircle);
            locMarker = L.circleMarker([${loc.coords.latitude}, ${loc.coords.longitude}], {
              radius: 8, color: '#1d4ed8', fillColor: '#1d4ed8', fillOpacity: 0.9, weight: 3
            }).addTo(map).bindPopup('You are here');
            locCircle = L.circle([${loc.coords.latitude}, ${loc.coords.longitude}], {
              radius: 50, color: 'rgba(29,78,216,0.3)', fillColor: 'rgba(29,78,216,0.1)', fillOpacity: 0.5, weight: 1
            }).addTo(map);
            map.setView([${loc.coords.latitude}, ${loc.coords.longitude}], 17);
          }
        })(); true;`);
    } catch (e: any) {
      setError(e.message || 'Location failed');
    }
  }, [setCurrentLocation]);

  const setCoverageMetric = useCallback((metric: 'speed' | 'signal') => {
    setCoverageMetricState(metric);
    mapRef.current?.injectJavaScript(`if (typeof setCoverageMetric === 'function') setCoverageMetric('${metric}'); true;`);
  }, []);

  const selectSim = useCallback(async (subId: number | null) => {
    setPreferredSubId(subId);
    try {
      if (subId == null) await SecureStore.deleteItemAsync('preferredSubId');
      else await SecureStore.setItemAsync('preferredSubId', String(subId));
    } catch { /* pin is best-effort storage; the in-memory choice still applies */ }
  }, []);

  const saveCarrierOverride = useCallback(async () => {
    const value = carrierOverride.trim();
    if (!value) return;
    await SecureStore.setItemAsync('carrierName', value);
    setCellularInfo(prev => (prev ? { ...prev, carrier: value } : prev));
    Alert.alert('Saved', `Carrier set to ${value}`);
  }, [carrierOverride]);

  const clearCarrierOverride = useCallback(async () => {
    try {
      await SecureStore.deleteItemAsync('carrierName');
      setCarrierOverride('');
      await loadNetworks();
    } catch {
      Alert.alert('Error', 'Failed to clear the carrier override.');
    }
  }, [loadNetworks]);

  const acceptDisclosure = useCallback(async () => {
    await SecureStore.setItemAsync('disclosureAccepted', 'true');
    setShowDisclosure(false);
  }, []);

  const retryMap = useCallback(() => {
    setWebError(null);
    mapRef.current?.reload();
  }, []);

  // Startup: permission state, pinned SIM, disclosure, background status.
  useEffect(() => {
    if (Platform.OS === 'web') return;
    void refreshPhonePerm();
    void refreshBgScan();
    SecureStore.getItemAsync('preferredSubId')
      .then(v => setPreferredSubId(v == null ? null : Number(v))).catch(() => {});
    SecureStore.getItemAsync('disclosureAccepted').then(v => { if (!v) setShowDisclosure(true); }).catch(() => {});
    SecureStore.getItemAsync('carrierName').then(v => { if (v) setCarrierOverride(v); }).catch(() => {});
    const sub = AppState.addEventListener('change', s => { if (s === 'active') void refreshPhonePerm(); });
    return () => sub.remove();
  }, [refreshPhonePerm, refreshBgScan]);

  // First scan on mount (native only), plus the 2-minute background-style
  // auto-post the old build ran while the app was open.
  useEffect(() => {
    if (Platform.OS === 'web') return;
    void loadNetworks();
    registerBackgroundScan().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const interval = setInterval(async () => {
      try {
        const loc = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        setCurrentLocation(loc.coords);
        let wifi: WifiNetwork[] = [];
        try {
          const WifiManager = require('react-native-wifi-reborn').default;
          const networks = await WifiManager.loadWifiList();
          const connectedSsid = await WifiManager.getCurrentWifiSSID().catch(() => '');
          wifi = (networks || []).map((n: any) => ({
            // No -70 fallback: an unreported reading must stay absent so
            // the server stores NULL, not a fabricated signal level.
            ssid: n.SSID || '', bssid: n.BSSID || '', strength: n.level ?? n.signalStrength,
            frequency: n.frequency, channel: n.channel, isConnected: (n.SSID || '') === connectedSsid,
          }));
        } catch {}
        const savedCarrier = await SecureStore.getItemAsync('carrierName').catch(() => null);
        const cellular = await readCellular(savedCarrier || undefined, preferredSubId);
        const connectedWifi = wifi.find(n => n.isConnected);
        const autoTarget = connectedWifi?.ssid || cellular?.carrier || '';
        if (!autoTarget) return;
        setWifiNetworks(wifi);
        setCellularInfo(cellular);
        const speed = await measureDownloadSpeed();
        await postScan(apiUrl, deviceId, {
          wifi, cellular, location: loc.coords, targetSsid: autoTarget,
          deviceId, timestamp: new Date().toISOString(), download_speed_mbps: speed,
        });
      } catch {}
    }, 120000);
    return () => clearInterval(interval);
  }, [apiUrl, deviceId, measureDownloadSpeed, preferredSubId, setCurrentLocation]);

  const value: ScanContextValue = {
    wifiNetworks, cellularInfo, targetSsid, setTargetSsid,
    scanning, saving, generating, error, locationDenied, hasScans,
    coverageMetric, setCoverageMetric,
    phonePerm, phoneBusy, sims, preferredSubId,
    carrierOverride, setCarrierOverride, saveCarrierOverride, clearCarrierOverride,
    bgScan, bgBusy, refreshBgScan, handleBgScanAction,
    loadNetworks, refreshLocation, saveScan, generateCoverage, requestPhone,
    selectSim, acceptDisclosure, showDisclosure,
    mapRef, webError, retryMap,
    mapUrl: `${apiUrl}/map?app=1`,
  };
  return <ScanContext.Provider value={value}>{children}</ScanContext.Provider>;
}

export function useScan() {
  const ctx = useContext(ScanContext);
  if (!ctx) throw new Error('useScan must be used within ScanProvider');
  return ctx;
}
