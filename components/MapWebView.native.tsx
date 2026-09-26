import React, { forwardRef, useImperativeHandle, useRef } from 'react';
import { WebView } from 'react-native-webview';
import type { MapHandle, MapWebViewProps } from './MapWebView.types';

export const MapWebView = forwardRef<MapHandle, MapWebViewProps>(function MapWebView(props, ref) {
  const webViewRef = useRef<WebView>(null);

  useImperativeHandle(ref, () => ({
    injectJavaScript: (script) => webViewRef.current?.injectJavaScript(script),
    reload: () => webViewRef.current?.reload(),
  }), []);

  return <WebView ref={webViewRef} {...(props as any)} />;
});
