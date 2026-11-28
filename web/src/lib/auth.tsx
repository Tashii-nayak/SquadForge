import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, setToken, setUnauthorizedHandler } from './api';
import { isNative, nativeBootstrap, onNativeMessage, sendToNative } from './native';
import type { Profile } from '../types';

interface AuthState {
  token: string | null;
  user: Profile | null;
  loading: boolean;
  signIn: (token: string, user: Profile) => void;
  signOut: () => void;
  setUser: (user: Profile) => void;
}

const AuthContext = createContext<AuthState | null>(null);
const STORAGE_KEY = 'quorum.token';

// Inside the app the token comes from the native shell and lives in memory only.
// In a browser it is kept in localStorage so a refresh does not sign the user out.
function initialToken(): string | null {
  if (isNative) return nativeBootstrap!.token;
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function persist(token: string | null) {
  if (isNative) return;
  try {
    if (token) localStorage.setItem(STORAGE_KEY, token);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can be unavailable (private mode); the session then lasts until the tab closes.
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [token, setTokenState] = useState<string | null>(() => {
    const t = initialToken();
    setToken(t);
    return t;
  });
  const [user, setUser] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(Boolean(token));

  const apply = useCallback((next: string | null) => {
    // Cached answers belong to the account that fetched them. Never show them to the next one.
    queryClient.clear();
    setToken(next);
    persist(next);
    setTokenState(next);
    if (!next) setUser(null);
  }, [queryClient]);

  const signIn = useCallback((next: string, profile: Profile) => {
    apply(next);
    setUser(profile);
  }, [apply]);

  const signOut = useCallback(() => {
    apply(null);
    sendToNative({ type: 'AUTH_EXPIRED' });
  }, [apply]);

  useEffect(() => {
    setUnauthorizedHandler(signOut);
  }, [signOut]);

  useEffect(() => onNativeMessage((message) => {
    if (message.type === 'AUTH') apply(message.token);
  }), [apply]);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api<Profile>('/me')
      .then((me) => {
        if (cancelled) return;
        setUser(me);
        sendToNative({ type: 'CACHE_PUT', key: 'me', data: me });
      })
      .catch(() => {})
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [token]);

  const value = useMemo(() => ({ token, user, loading, signIn, signOut, setUser }), [token, user, loading, signIn, signOut]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
