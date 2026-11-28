// GENERATED COPY of shared/bridge.ts. Do not edit here: change the source and run `npm run sync:bridge`.
/**
 * The contract between the native shell and the web layer.
 *
 * This file is the single source of truth. `npm run sync:bridge` (repo root) copies it into
 * web/src/lib and mobile/src so both sides compile against the same message types.
 *
 * Transport:
 *   native -> web : the shell calls `window.__quorumReceive(message)` inside the WebView
 *   web -> native : the page calls `window.ReactNativeWebView.postMessage(JSON.stringify(message))`
 *
 * Start-up state (token and theme) is injected as `window.__QUORUM_NATIVE__` before the page
 * loads, so the first render is already signed in and correctly themed.
 */

export type ThemeMode = 'light' | 'dark';

export type NativeToWeb =
  /** The native login (or logout) result. The web layer never shows its own login inside the app. */
  | { type: 'AUTH'; token: string | null }
  /** The user flipped the native theme switch. */
  | { type: 'THEME'; mode: ThemeMode }
  /** Speech recognised by the device. `final` is false for live partial results. */
  | { type: 'VOICE_TEXT'; text: string; final: boolean }
  /** The native QR scanner read a team code. */
  | { type: 'QR_RESULT'; teamCode: string }
  /** A native tab was pressed or a notification was tapped: show this route. */
  | { type: 'NAVIGATE'; path: string };

export type WebToNative =
  /** Open the native camera scanner. */
  | { type: 'OPEN_SCANNER' }
  /** Start listening on the device microphone. */
  | { type: 'START_VOICE' }
  /** Hand data to the native offline cache (shown on the native offline screen). */
  | { type: 'CACHE_PUT'; key: CacheKey; data: unknown }
  /** The API rejected the token: the shell must sign the user out. */
  | { type: 'AUTH_EXPIRED' }
  /** The web layer changed route, so the native tab bar can highlight the right tab. */
  | { type: 'ROUTE'; path: string };

export type CacheKey = 'feed' | 'teams' | 'me';

export interface NativeBootstrap {
  token: string | null;
  theme: ThemeMode;
}

const NATIVE_TO_WEB = new Set(['AUTH', 'THEME', 'VOICE_TEXT', 'QR_RESULT', 'NAVIGATE']);
const WEB_TO_NATIVE = new Set(['OPEN_SCANNER', 'START_VOICE', 'CACHE_PUT', 'AUTH_EXPIRED', 'ROUTE']);

/** Runtime guards: both sides ignore anything that is not a known message. */
export function isNativeToWeb(value: unknown): value is NativeToWeb {
  return typeof value === 'object' && value !== null && NATIVE_TO_WEB.has((value as { type?: string }).type ?? '');
}

export function isWebToNative(value: unknown): value is WebToNative {
  return typeof value === 'object' && value !== null && WEB_TO_NATIVE.has((value as { type?: string }).type ?? '');
}

/** A team QR code encodes a link to the web join page, so it also works from the phone's camera app. */
export function joinUrl(webOrigin: string, teamCode: string): string {
  return `${webOrigin.replace(/\/$/, '')}/join/${teamCode}`;
}

/** Accepts either a join link or a bare code, returns the code or null. */
export function parseTeamCode(scanned: string): string | null {
  const match = scanned.trim().match(/(?:\/join\/)?([A-Za-z0-9]{6,12})\/?$/);
  return match ? match[1].toUpperCase() : null;
}
