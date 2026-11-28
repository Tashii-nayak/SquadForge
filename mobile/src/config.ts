// Where the app finds the API and the web layer.
//
// During development nothing needs configuring: the phone already connects to the computer running
// `expo start` (that is how it loads the app), so the API (port 4100) and web app (port 5273) are
// looked for on that same computer. EXPO_PUBLIC_API_URL / EXPO_PUBLIC_WEB_URL override this, for a
// deployed server or a release build.
import Constants from 'expo-constants';

const trim = (url: string) => url.replace(/\/$/, '');

/** The host of the computer running `expo start`, as the phone sees it (e.g. 192.168.1.20). */
const devHost = Constants.expoConfig?.hostUri?.split(':')[0] ?? null;
const onDevHost = (port: number) => `http://${devHost ?? 'localhost'}:${port}`;

export const API_URL = trim(process.env.EXPO_PUBLIC_API_URL || onDevHost(4100));
export const WEB_URL = trim(process.env.EXPO_PUBLIC_WEB_URL || onDevHost(5273));

/** scheme://host:port of the web layer. The WebView refuses to load anything else. */
export const WEB_ORIGIN = WEB_URL.match(/^https?:\/\/[^/]+/)?.[0] ?? WEB_URL;

/**
 * True only for URLs on exactly our web origin. A plain prefix check is not enough:
 * "https://quorum.app.evil.com" starts with "https://quorum.app".
 */
export function isWebOrigin(url: string): boolean {
  return url === WEB_ORIGIN || url.startsWith(`${WEB_ORIGIN}/`) || url.startsWith(`${WEB_ORIGIN}?`) || url.startsWith(`${WEB_ORIGIN}#`);
}
