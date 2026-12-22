import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import type { MapHandle, MapWebViewProps } from './MapWebView.types';

export const MapWebView = forwardRef<MapHandle, MapWebViewProps>(function MapWebView(
  { source, style, onLoadStart, onError, renderLoading, renderError },
  ref,
) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useImperativeHandle(ref, () => ({
    injectJavaScript: (script) => {
      const frameWindow = iframeRef.current?.contentWindow as unknown as
        | { eval: (script: string) => unknown }
        | null;
      if (!frameWindow) return;
      try {
        frameWindow.eval(script);
      } catch (error) {
        console.warn('Map script failed:', error);
      }
    },
    reload: () => {
      setFailed(false);
      setLoading(true);
      iframeRef.current?.contentWindow?.location.reload();
    },
  }), []);

  useEffect(() => {
    setLoading(true);
    setFailed(false);
    onLoadStart?.();
    // Intentionally keyed to the map URL: the callback is an inline prop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.uri]);

  if (failed) {
    return (
      <View style={[styles.state, style as any]}>
        {renderError?.() ?? (
          <>
            <Text style={styles.title}>Map unavailable</Text>
            <Text style={styles.body}>Could not load the map.</Text>
          </>
        )}
      </View>
    );
  }

  return (
    <View style={[styles.frame, style as any]}>
      <iframe
        ref={iframeRef}
        title="NetRange coverage map"
        src={source.uri}
        style={{ border: 0, width: '100%', height: '100%' }}
        onLoad={() => setLoading(false)}
        onError={() => {
          setLoading(false);
          setFailed(true);
          onError?.({ nativeEvent: { description: 'Could not load the map.' } });
        }}
      />
      {loading && (
        <View style={styles.loadingOverlay}>
          {renderLoading?.() ?? <ActivityIndicator size="large" color="#1d4ed8" />}
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  frame: { flex: 1, overflow: 'hidden' },
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#f9fafb',
  },
  state: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    backgroundColor: '#f9fafb',
  },
  title: { color: '#111827', fontSize: 18, fontWeight: '700', marginBottom: 8 },
  body: { color: '#4b5563', fontSize: 14, textAlign: 'center' },
});
