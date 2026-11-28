// Session state for the native shell.
//
// The JWT is kept in the device keystore (expo-secure-store), encrypted at rest. On a cold start,
// or after the app has been in the background for a while, the session is "locked": the token is
// held back from the rest of the app (API calls, the WebView) until the user passes the
// biometric prompt. The lock is enforced by this app, not by the keystore itself; binding the
// keystore entry to biometrics (SecureStore `requireAuthentication`) is the next hardening step.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { api } from './api';
import { biometricStatus, unlockWithBiometrics, type BiometricStatus } from './native/biometrics';
import { cacheClear } from './native/cache';
import { unregisterNotifications } from './native/notifications';
import type { Profile } from './types';

type Status = 'loading' | 'signed-out' | 'locked' | 'unlocked';

interface SessionState {
  status: Status;
  token: string | null;
  biometrics: BiometricStatus;
  signIn: (email: string, password: string) => Promise<void>;
  register: (name: string, email: string, password: string) => Promise<void>;
  unlock: () => Promise<boolean>;
  signOut: () => Promise<void>;
}

const TOKEN_KEY = 'quorum.token';
const RELOCK_AFTER_MS = 2 * 60 * 1000;

const SessionContext = createContext<SessionState | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading');
  const [token, setToken] = useState<string | null>(null);
  const [biometrics, setBiometrics] = useState<BiometricStatus>('unsupported');
  const stored = useRef<string | null>(null);
  const backgroundedAt = useRef<number | null>(null);

  useEffect(() => {
    (async () => {
      const [saved, bio] = await Promise.all([
        SecureStore.getItemAsync(TOKEN_KEY).catch(() => null),
        biometricStatus().catch(() => 'unsupported' as const),
      ]);
      setBiometrics(bio);
      stored.current = saved;
      if (!saved) setStatus('signed-out');
      else if (bio === 'ready') setStatus('locked');
      else {
        // No biometrics on this device: there is nothing to lock with, so resume the session.
        setToken(saved);
        setStatus('unlocked');
      }
    })();
  }, []);

  // Lock again when the app comes back after being in the background for a while.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background') backgroundedAt.current = Date.now();
      if (state === 'active' && backgroundedAt.current) {
        const away = Date.now() - backgroundedAt.current;
        backgroundedAt.current = null;
        if (away > RELOCK_AFTER_MS && stored.current && biometrics === 'ready') {
          setToken(null);
          setStatus('locked');
        }
      }
    });
    return () => sub.remove();
  }, [biometrics]);

  const start = useCallback(async (next: string) => {
    await SecureStore.setItemAsync(TOKEN_KEY, next);
    stored.current = next;
    setToken(next);
    setStatus('unlocked');
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    const res = await api<{ token: string; user: Profile }>('/auth/login', { body: { email, password } });
    await start(res.token);
  }, [start]);

  const register = useCallback(async (name: string, email: string, password: string) => {
    const res = await api<{ token: string; user: Profile }>('/auth/register', { body: { name, email, password } });
    await start(res.token);
  }, [start]);

  const unlock = useCallback(async () => {
    if (!stored.current) return false;
    const ok = await unlockWithBiometrics().catch(() => false);
    if (ok) {
      setToken(stored.current);
      setStatus('unlocked');
    }
    return ok;
  }, []);

  const signOut = useCallback(async () => {
    await unregisterNotifications(stored.current);
    await SecureStore.deleteItemAsync(TOKEN_KEY).catch(() => {});
    await cacheClear();
    stored.current = null;
    setToken(null);
    setStatus('signed-out');
  }, []);

  const value = useMemo(() => ({ status, token, biometrics, signIn, register, unlock, signOut }), [status, token, biometrics, signIn, register, unlock, signOut]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionState {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}
