import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSession } from '../session';
import { useTheme } from '../theme';
import { Card, Body, Button, Heading } from '../components/ui';

/** Shown on a cold start when a session exists: the token stays in the keystore until unlocked. */
export function LockScreen() {
  const { colors } = useTheme();
  const { unlock, signOut } = useSession();
  const [failed, setFailed] = useState(false);
  const asked = useRef(false);

  async function tryUnlock() {
    setFailed(false);
    if (!(await unlock())) setFailed(true);
  }

  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    tryUnlock();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.panel, justifyContent: 'center', padding: 24 }}>
      <Card>
        <View style={{ gap: 14 }}>
          <Heading>Quorum is locked</Heading>
          <Body>{failed ? 'That did not work. Try again, or sign in with your password.' : 'Use your fingerprint or face to continue.'}</Body>
          <Button label="Unlock" variant="primary" onPress={tryUnlock} />
          <Button label="Sign in with password instead" onPress={signOut} />
        </View>
      </Card>
    </SafeAreaView>
  );
}
