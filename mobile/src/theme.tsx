// Design tokens, matching web/src/styles.css, plus the light/dark switch.
// The chosen mode is saved on the device and pushed to the WebView over the bridge.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ThemeMode } from './bridge';

const palettes = {
  light: {
    bg: '#ffffff', panel: '#fafafa', surface: '#ffffff', hover: '#f4f4f5', border: '#e7e7ea', borderStrong: '#d4d4d8',
    text: '#18181b', muted: '#6b6b76', faint: '#a1a1aa', ink: '#18181b', onInk: '#ffffff',
    accent: '#4338ca', accentSoft: '#eef0fe', good: '#15803d', goodSoft: '#edf9f1',
    warn: '#b45309', warnSoft: '#fef6e9', danger: '#b91c1c', dangerSoft: '#fdf0f0',
  },
  dark: {
    bg: '#0c0c0e', panel: '#101013', surface: '#141417', hover: '#1c1c21', border: '#25252b', borderStrong: '#34343c',
    text: '#f4f4f5', muted: '#a0a0ab', faint: '#6b6b76', ink: '#f4f4f5', onInk: '#18181b',
    accent: '#a5abff', accentSoft: '#1d1e38', good: '#4ade80', goodSoft: '#0f2418',
    warn: '#fbbf24', warnSoft: '#2a2010', danger: '#f87171', dangerSoft: '#2a1416',
  },
};

export type Palette = typeof palettes.light;

interface ThemeState { mode: ThemeMode; colors: Palette; setMode: (mode: ThemeMode) => void }

const ThemeContext = createContext<ThemeState>({ mode: 'light', colors: palettes.light, setMode: () => {} });
const STORAGE_KEY = 'quorum.theme';

export function ThemeProvider({ children }: { children: ReactNode }) {
  const system = useColorScheme();
  const [mode, setModeState] = useState<ThemeMode>(system === 'dark' ? 'dark' : 'light');

  useEffect(() => {
    AsyncStorage.getItem(STORAGE_KEY).then((saved) => {
      if (saved === 'light' || saved === 'dark') setModeState(saved);
    }).catch(() => {});
  }, []);

  const setMode = useCallback((next: ThemeMode) => {
    setModeState(next);
    AsyncStorage.setItem(STORAGE_KEY, next).catch(() => {});
  }, []);

  const value = useMemo(() => ({ mode, colors: palettes[mode], setMode }), [mode, setMode]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export const useTheme = () => useContext(ThemeContext);
