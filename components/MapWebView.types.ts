import type { ReactNode } from 'react';

export interface MapHandle {
  injectJavaScript: (script: string) => void;
  reload: () => void;
}

export interface MapErrorEvent {
  nativeEvent?: {
    description?: string;
    navigationFailure?: boolean;
  };
}

export interface MapWebViewProps {
  source: { uri: string };
  style?: unknown;
  javaScriptEnabled?: boolean;
  domStorageEnabled?: boolean;
  onLoadStart?: () => void;
  onError?: (event: MapErrorEvent) => void;
  renderLoading?: () => ReactNode;
  renderError?: () => ReactNode;
}
