// Dynamic part of the Expo config (app.json holds the static part).
//
// Android blocks plain http:// by default. That is what we want in a real build, but local
// development points the app at http://<your computer>:4100, so cleartext is allowed only when
// one of the configured URLs is http. A build pointed at https URLs ships with it disabled.
module.exports = ({ config }) => {
  const urls = [process.env.EXPO_PUBLIC_API_URL, process.env.EXPO_PUBLIC_WEB_URL];
  const allConfigured = urls.every(Boolean);
  const usesHttp = !allConfigured || urls.some((url) => url.startsWith('http://'));
  return {
    ...config,
    plugins: [...(config.plugins ?? []), ['expo-build-properties', { android: { usesCleartextTraffic: usesHttp } }]],
  };
};
