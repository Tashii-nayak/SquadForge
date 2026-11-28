// Web side of the native bridge. In a normal browser every function here is a safe no-op,
// which is what lets the same build run as a website and inside the app's WebView.
import { isNativeToWeb, type NativeBootstrap, type NativeToWeb, type WebToNative } from './bridge';

declare global {
  interface Window {
    __QUORUM_NATIVE__?: NativeBootstrap;
    __quorumReceive?: (message: unknown) => void;
    ReactNativeWebView?: { postMessage: (data: string) => void };
  }
}

// `ReactNativeWebView` is installed by the native WebView itself, so it is always present before
// any page script runs. The bootstrap object is injected by a script and, on Android, can arrive
// a moment after the page starts; if it is missing the page starts signed out and the shell
// re-sends AUTH and THEME as soon as the load finishes.
export const isNative = Boolean(window.ReactNativeWebView);
export const nativeBootstrap: NativeBootstrap | null = isNative
  ? window.__QUORUM_NATIVE__ ?? { token: null, theme: 'light' }
  : null;

type Listener = (message: NativeToWeb) => void;
const listeners = new Set<Listener>();

window.__quorumReceive = (message) => {
  if (!isNativeToWeb(message)) return;
  listeners.forEach((listener) => listener(message));
};

export function onNativeMessage(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function sendToNative(message: WebToNative): void {
  if (isNative) window.ReactNativeWebView!.postMessage(JSON.stringify(message));
}
