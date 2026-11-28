// The hybrid shell: native tab bar and native features around one WebView that renders the web
// layer. All communication with the page goes through the typed bridge in ./bridge.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BackHandler, Linking, Text, View } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import { SafeAreaView } from 'react-native-safe-area-context';
import { isWebToNative, type NativeBootstrap, type NativeToWeb } from './bridge';
import { WEB_ORIGIN, WEB_URL, isWebOrigin } from './config';
import { cachePut } from './native/cache';
import { useNotifications, type PushMode } from './native/notifications';
import { useVoiceInput } from './native/voice';
import { useSession } from './session';
import { useTheme } from './theme';
import { ScannerModal } from './components/ScannerModal';
import { TabBar, TABS, tabForPath, type TabKey } from './components/TabBar';
import { Banner } from './components/ui';
import { OfflineScreen } from './screens/OfflineScreen';
import { ProfileScreen } from './screens/ProfileScreen';

export function Shell() {
  const { colors, mode } = useTheme();
  const { token, signOut } = useSession();
  const webview = useRef<WebView<{}>>(null);
  const [tab, setTab] = useState<TabKey>('projects');
  const [online, setOnline] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [pushMode, setPushMode] = useState<PushMode>('polling');
  const [webKey, setWebKey] = useState(0);

  /** native -> web */
  const send = useCallback((message: NativeToWeb) => {
    webview.current?.injectJavaScript(`window.__quorumReceive && window.__quorumReceive(${JSON.stringify(message)}); true;`);
  }, []);

  // Where the web layer currently is (from ROUTE messages), and a navigation waiting for the page to load.
  const webPath = useRef('/');
  const pageReady = useRef(false);
  const pendingPath = useRef<string | null>(null);

  const openPath = useCallback((path: string) => {
    setTab(tabForPath(path));
    if (pageReady.current) send({ type: 'NAVIGATE', path });
    else pendingPath.current = path; // e.g. a notification tapped before the page finished loading
  }, [send]);

  const voice = useVoiceInput(useCallback((text: string, final: boolean) => send({ type: 'VOICE_TEXT', text, final }), [send]));
  useNotifications(token, openPath, setPushMode);

  useEffect(() => NetInfo.addEventListener((state) => {
    // Only "no network at all" counts as offline. A Wi-Fi network without internet (a LAN demo
    // setup) can still reach a local server; if it cannot, the WebView's onError reports it.
    setOnline(state.isConnected !== false);
  }), []);

  // Back online after a failed load: the old page is dead, so load a fresh one.
  useEffect(() => {
    if (online && loadFailed) {
      setLoadFailed(false);
      pageReady.current = false;
      setWebKey((k) => k + 1);
    }
    // Only the offline -> online transition should trigger this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online]);

  // Android back button: go back inside the web layer before leaving the app.
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (scannerOpen) return false; // the modal handles its own back press
      if (tab === 'profile') {
        setTab(tabForPath(webPath.current));
        return true;
      }
      if (!TABS.some((t) => t.path === webPath.current)) {
        webview.current?.injectJavaScript('history.back(); true;');
        return true;
      }
      return false; // on a tab's root screen: default behaviour (leave the app)
    });
    return () => sub.remove();
  }, [tab, scannerOpen]);

  // Keep the page in sync after its first load.
  useEffect(() => send({ type: 'THEME', mode }), [mode, send]);
  useEffect(() => send({ type: 'AUTH', token }), [token, send]);

  // Start-up state for the page. Evaluated before any page script on every (re)load.
  const bootstrap = useMemo(() => {
    const state: NativeBootstrap = { token, theme: mode };
    // Guarded by origin: this script runs for whatever page starts loading, and the token must
    // only ever be handed to our own web app.
    return `if (location.origin === ${JSON.stringify(WEB_ORIGIN)}) { window.__QUORUM_NATIVE__ = ${JSON.stringify(state)}; } true;`;
  }, [token, mode]);

  // On Android the bootstrap script can lose the race with the page's own scripts, so the state
  // is sent again once the page has loaded. Sending it twice is harmless.
  const onLoadEnd = useCallback(() => {
    pageReady.current = true;
    send({ type: 'AUTH', token });
    send({ type: 'THEME', mode });
    if (pendingPath.current) {
      send({ type: 'NAVIGATE', path: pendingPath.current });
      pendingPath.current = null;
    }
  }, [send, token, mode]);

  /** web -> native */
  const onMessage = useCallback((event: WebViewMessageEvent) => {
    // Only our own origin may talk to the shell.
    if (!isWebOrigin(event.nativeEvent.url)) return;
    let message: unknown;
    try {
      message = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    if (!isWebToNative(message)) return;
    switch (message.type) {
      case 'OPEN_SCANNER': setScannerOpen(true); break;
      case 'START_VOICE': voice.start(); break;
      case 'CACHE_PUT': cachePut(message.key, message.data); break;
      case 'AUTH_EXPIRED': signOut(); break;
      case 'ROUTE':
        webPath.current = message.path;
        setTab((current) => (current === 'profile' ? current : tabForPath(message.path)));
        break;
    }
  }, [voice, signOut]);

  function selectTab(next: TabKey) {
    setTab(next);
    const path = TABS.find((t) => t.key === next)?.path;
    if (path) send({ type: 'NAVIGATE', path });
  }

  function retry() {
    setLoadFailed(false);
    pageReady.current = false;
    setWebKey((k) => k + 1);
    NetInfo.refresh();
  }

  const showOffline = !online || loadFailed;

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: colors.surface }}>
      <View style={{ paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border, backgroundColor: colors.surface }}>
        <Text style={{ fontSize: 16, fontWeight: '600', letterSpacing: -0.2, color: colors.text }}>Quorum</Text>
      </View>

      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        {/* The WebView stays mounted under the native screens so it keeps its state. */}
        <View style={{ flex: 1, display: tab === 'profile' || showOffline ? 'none' : 'flex' }}>
          <WebView<{}>
            key={webKey}
            ref={webview}
            source={{ uri: `${WEB_URL}/` }}
            injectedJavaScriptBeforeContentLoaded={bootstrap}
            onMessage={onMessage}
            onLoadEnd={onLoadEnd}
            originWhitelist={[WEB_ORIGIN]}
            // The WebView is locked to our own web app. Any other link opens in the system browser.
            onShouldStartLoadWithRequest={(request) => {
              if (isWebOrigin(request.url) || request.url === 'about:blank') return true;
              Linking.openURL(request.url).catch(() => {});
              return false;
            }}
            onError={() => setLoadFailed(true)}
            onHttpError={(e) => e.nativeEvent.statusCode >= 500 && setLoadFailed(true)}
            javaScriptEnabled
            setSupportMultipleWindows={false}
            allowsBackForwardNavigationGestures
            style={{ flex: 1, backgroundColor: colors.bg }}
          />
        </View>
        {showOffline && tab !== 'profile' && <OfflineScreen onRetry={retry} />}
        {tab === 'profile' && <ProfileScreen online={online} pushMode={pushMode} />}

        {voice.listening && (
          <View style={{ position: 'absolute', left: 16, right: 16, bottom: 12 }}>
            <Banner tone="info" text="Listening... speak your goal" />
          </View>
        )}
        {voice.error && !voice.listening && (
          <View style={{ position: 'absolute', left: 16, right: 16, bottom: 12 }}>
            <Banner tone="warn" text={voice.error} />
          </View>
        )}
      </View>

      <TabBar active={tab} onSelect={selectTab} />

      <ScannerModal
        visible={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onCode={(teamCode) => {
          setScannerOpen(false);
          setTab('teams');
          send({ type: 'QR_RESULT', teamCode });
        }}
      />
    </SafeAreaView>
  );
}
