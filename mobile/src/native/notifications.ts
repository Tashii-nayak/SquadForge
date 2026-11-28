// Push notifications, with a polling fallback.
//
// Primary path: the device registers an Expo push token with the API; the API pushes on invites
// and replies. Fallback path (no token: emulator, permission denied, push not configured): every
// time the app comes to the foreground, and every 30 seconds while it is open, it asks the API
// for notifications newer than the last one it has seen and shows them as local notifications.
import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as Device from 'expo-device';
import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { api } from '../api';
import type { AppNotification } from '../types';

const LAST_SEEN_KEY = 'quorum.notifications.lastSeen';
const PUSH_TOKEN_KEY = 'quorum.notifications.pushToken';
const POLL_MS = 30_000;
/** Ids already shown as a local notification in this app run (a second guard against repeats). */
const shown = new Set<string>();

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

async function ensurePermission(): Promise<boolean> {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('default', { name: 'Team updates', importance: Notifications.AndroidImportance.HIGH });
  }
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  return (await Notifications.requestPermissionsAsync()).granted;
}

/** Returns the Expo push token, or null when remote push is not available on this device/build. */
async function registerForRemotePush(token: string): Promise<string | null> {
  try {
    if (!Device.isDevice) return null;
    const projectId = Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
    if (!projectId) return null; // remote push needs an EAS project id (set by `eas init`)
    const pushToken = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
    await api('/me/device-token', { token, body: { token: pushToken } });
    await AsyncStorage.setItem(PUSH_TOKEN_KEY, pushToken);
    return pushToken;
  } catch {
    return null;
  }
}

/**
 * Stop this device receiving the signed-out user's notifications, and forget the polling marker
 * so the next account does not inherit it. Best effort: sign-out must work offline too.
 */
export async function unregisterNotifications(token: string | null): Promise<void> {
  try {
    const pushToken = await AsyncStorage.getItem(PUSH_TOKEN_KEY);
    if (pushToken && token) await api('/me/device-token', { token, method: 'DELETE', body: { token: pushToken } });
  } catch {
    // The server also re-assigns a device token to whoever registers it next.
  }
  shown.clear();
  await AsyncStorage.multiRemove([PUSH_TOKEN_KEY, LAST_SEEN_KEY]).catch(() => {});
}

async function pollOnce(token: string, showLocally: boolean): Promise<void> {
  const lastSeen = await AsyncStorage.getItem(LAST_SEEN_KEY);
  if (!lastSeen) {
    // First poll on this device: start the clock now, so history is not replayed but the very
    // next notification (for example a first invite) is shown.
    await AsyncStorage.setItem(LAST_SEEN_KEY, new Date().toISOString());
    return;
  }
  const { items } = await api<{ items: AppNotification[] }>(`/notifications?since=${encodeURIComponent(lastSeen)}`, { token });
  if (!items.length) return;
  await AsyncStorage.setItem(LAST_SEEN_KEY, items[0].createdAt);
  if (!showLocally) return;
  for (const item of items.filter((n) => !n.read && !shown.has(n.id)).reverse()) {
    shown.add(item.id);
    await Notifications.scheduleNotificationAsync({
      content: { title: item.title, body: item.body, data: { ...item.data, type: item.type } },
      trigger: null,
    });
  }
}

export type PushMode = 'remote' | 'polling' | 'off';

/**
 * Wires notifications up for a signed-in session.
 * @param onOpen called with a web path when the user taps a notification
 * @param onMode reports which delivery path is active (shown on the profile screen)
 */
export function useNotifications(token: string | null, onOpen: (path: string) => void, onMode: (mode: PushMode) => void) {
  const openRef = useRef(onOpen);
  openRef.current = onOpen;
  const modeRef = useRef(onMode);
  modeRef.current = onMode;

  useEffect(() => {
    const open = (response: Notifications.NotificationResponse) => {
      const data = response.notification.request.content.data as { projectId?: string } | undefined;
      openRef.current(data?.projectId ? `/projects/${data.projectId}` : '/inbox');
    };
    // A tap that launched the app (or arrived while it was locked) happened before this listener existed.
    const last = Notifications.getLastNotificationResponse();
    if (last) {
      open(last);
      Notifications.clearLastNotificationResponse();
    }
    const sub = Notifications.addNotificationResponseReceivedListener(open);
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | undefined;
    let appStateSub: { remove: () => void } | undefined;

    (async () => {
      const allowed = await ensurePermission().catch(() => false);
      if (cancelled) return;
      if (!allowed) {
        modeRef.current('off');
        return;
      }
      const remote = await registerForRemotePush(token);
      if (cancelled) return;
      modeRef.current(remote ? 'remote' : 'polling');
      // With remote push the server delivers the alert; polling then only keeps the marker fresh.
      const poll = () => pollOnce(token, !remote).catch(() => {});
      poll();
      timer = setInterval(() => AppState.currentState === 'active' && poll(), POLL_MS);
      appStateSub = AppState.addEventListener('change', (state) => state === 'active' && poll());
    })();

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      appStateSub?.remove();
    };
  }, [token]);
}
