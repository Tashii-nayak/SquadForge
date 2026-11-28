import { ActivityIndicator, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { SessionProvider, useSession } from './src/session';
import { ThemeProvider, useTheme } from './src/theme';
import { Shell } from './src/Shell';
import { LoginScreen } from './src/screens/LoginScreen';
import { LockScreen } from './src/screens/LockScreen';

function Root() {
  const { status } = useSession();
  const { colors, mode } = useTheme();
  return (
    <>
      <StatusBar style={mode === 'light' ? 'dark' : 'light'} />
      {status === 'loading' && <View style={{ flex: 1, justifyContent: 'center', backgroundColor: colors.bg }}><ActivityIndicator color={colors.text} /></View>}
      {status === 'signed-out' && <LoginScreen />}
      {status === 'locked' && <LockScreen />}
      {status === 'unlocked' && <Shell />}
    </>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <SessionProvider>
          <Root />
        </SessionProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
