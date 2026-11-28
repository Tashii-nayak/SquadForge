// Offline cache. The web layer hands over its latest data with CACHE_PUT; the native offline
// screen reads it back when there is no network (the remote WebView cannot load then).
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { CacheKey } from '../bridge';

const key = (name: CacheKey) => `quorum.cache.${name}`;

export interface Cached<T> { data: T; savedAt: string }

export async function cachePut(name: CacheKey, data: unknown): Promise<void> {
  try {
    await AsyncStorage.setItem(key(name), JSON.stringify({ data, savedAt: new Date().toISOString() }));
  } catch {
    // A full or unavailable store must never break the online experience.
  }
}

export async function cacheGet<T>(name: CacheKey): Promise<Cached<T> | null> {
  try {
    const raw = await AsyncStorage.getItem(key(name));
    return raw ? (JSON.parse(raw) as Cached<T>) : null;
  } catch {
    return null;
  }
}

export async function cacheClear(): Promise<void> {
  await AsyncStorage.multiRemove((['feed', 'teams', 'me'] as CacheKey[]).map(key)).catch(() => {});
}
