import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { errorMessage } from '../api';
import { useSession } from '../session';
import { useTheme } from '../theme';
import { Banner, Card, Body, Button, Field } from '../components/ui';

/** Native sign-in. The web layer never shows its own login inside the app. */
export function LoginScreen() {
  const { colors } = useTheme();
  const { signIn, register, biometrics } = useSession();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  const submit = () => run(() => (mode === 'login' ? signIn(email.trim(), password) : register(name.trim(), email.trim(), password)));

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.panel }}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={{ padding: 20, gap: 18, flexGrow: 1, justifyContent: 'center' }} keyboardShouldPersistTaps="handled">
          <View style={{ gap: 8 }}>
            <Text style={{ fontSize: 17, fontWeight: '600', color: colors.text }}>Quorum</Text>
            <Text style={{ fontSize: 30, lineHeight: 34, fontWeight: '600', letterSpacing: -1, color: colors.text }}>The right team,{'\n'}<Text style={{ color: colors.accent }}>with reasons.</Text></Text>
          </View>
          <Card>
            <View style={{ gap: 14 }}>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}><Button small label="Sign in" variant={mode === 'login' ? 'primary' : 'default'} onPress={() => setMode('login')} /></View>
                <View style={{ flex: 1 }}><Button small label="Create account" variant={mode === 'register' ? 'primary' : 'default'} onPress={() => setMode('register')} /></View>
              </View>
              {mode === 'register' && <Field label="Full name" value={name} onChangeText={setName} autoComplete="name" />}
              <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" keyboardType="email-address" autoComplete="email" />
              <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete={mode === 'login' ? 'current-password' : 'new-password'} />
              {error && <Banner tone="danger" text={error} />}
              <Button label={mode === 'login' ? 'Sign in' : 'Create account'} variant="primary" busy={busy} onPress={submit} />
              <Button label="Use the demo account" disabled={busy} onPress={() => run(() => signIn('demo@quorum.test', 'demo1234'))} />
              <Body muted>
                {biometrics === 'ready'
                  ? 'Next time, unlock with your fingerprint or face.'
                  : 'Set up a fingerprint or face on this phone to unlock the app without a password.'}
              </Body>
            </View>
          </Card>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
