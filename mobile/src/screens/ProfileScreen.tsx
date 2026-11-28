// Native profile screen: edit your matching profile, switch theme, see device feature status.
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Switch, Text, View } from 'react-native';
import { api, ApiError, errorMessage } from '../api';
import { cacheGet, cachePut } from '../native/cache';
import type { PushMode } from '../native/notifications';
import { useSession } from '../session';
import { useTheme } from '../theme';
import type { Profile } from '../types';
import { Banner, Card, Body, Button, Chip, Field, Heading } from '../components/ui';

const DOMAINS = ['fintech', 'healthtech', 'edtech', 'ai', 'climate', 'gaming', 'social', 'ecommerce'];
const DAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const SLOTS = ['AM', 'PM', 'Eve'];
const PUSH_LABEL: Record<PushMode, string> = {
  remote: 'Push notifications are on.',
  polling: 'Notifications arrive when the app is open or reopened (remote push is not set up on this build).',
  off: 'Notifications are turned off in system settings.',
};

export function ProfileScreen({ online, pushMode }: { online: boolean; pushMode: PushMode }) {
  const { colors, mode, setMode } = useTheme();
  const { token, signOut, biometrics } = useSession();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [catalogue, setCatalogue] = useState<{ name: string; category: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // True while there are unsaved edits; a background refresh must not overwrite them.
  const dirty = useRef(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // Show the cached profile immediately, then refresh from the API when online.
      const cached = await cacheGet<Profile>('me');
      if (!cancelled && cached && !dirty.current) setProfile(cached.data);
      if (!online) return;
      try {
        const [me, skills] = await Promise.all([
          api<Profile>('/me', { token }),
          api<{ items: { name: string; category: string }[] }>('/skills', { token }),
        ]);
        if (cancelled) return;
        setCatalogue(skills.items);
        if (dirty.current) return;
        setProfile(me);
        cachePut('me', me);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) signOut();
        else setError(errorMessage(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, online]);

  const patch = (changes: Partial<Profile>) => {
    dirty.current = true;
    setProfile((current) => (current ? { ...current, ...changes } : current));
    setSaved(false);
  };

  async function save() {
    if (!profile) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await api<Profile>('/me', {
        token,
        method: 'PUT',
        body: {
          name: profile.name, headline: profile.headline, bio: profile.bio, interests: profile.interests, experienceLevel: profile.experienceLevel,
          skills: profile.skills.map((s) => ({ name: s.name, level: s.level })), availability: profile.availability,
        },
      });
      dirty.current = false;
      setProfile(updated);
      cachePut('me', updated);
      setSaved(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!profile) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg, padding: 16, gap: 12 }}>
        <Heading>Profile</Heading>
        <Body muted>{error ?? (online ? 'Loading your profile' : 'Connect to the internet to load your profile.')}</Body>
        <Button label="Sign out" onPress={signOut} />
      </View>
    );
  }

  const hasSkill = (name: string) => profile.skills.some((s) => s.name === name);
  const hasSlot = (day: number, slot: number) => profile.availability.some((a) => a.day === day && a.slot === slot);
  const categories = [...new Set(catalogue.map((s) => s.category))];

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.bg }} contentContainerStyle={{ padding: 16, gap: 18 }} keyboardShouldPersistTaps="handled">
      <Heading>Profile</Heading>
      {!online && <Banner tone="warn" text="Offline: showing your saved profile. Changes need a connection." />}

      <Card>
        <View style={{ gap: 12 }}>
          <Field label="Name" value={profile.name} onChangeText={(name) => patch({ name })} maxLength={80} />
          <Field label="Headline" value={profile.headline} onChangeText={(headline) => patch({ headline })} maxLength={120} placeholder="Backend developer · 3rd year CSE" />
          <Field label="About" value={profile.bio} onChangeText={(bio) => patch({ bio })} maxLength={600} multiline style={{ minHeight: 80, textAlignVertical: 'top' }} />
          <Body bold>Experience level</Body>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {[1, 2, 3, 4, 5].map((level) => (
              <Chip key={level} label={String(level)} selected={profile.experienceLevel === level} onPress={() => patch({ experienceLevel: level })} />
            ))}
          </View>
        </View>
      </Card>

      {categories.length > 0 && (
        <Card>
          <View style={{ gap: 12 }}>
            <Heading size={19}>Skills</Heading>
            {categories.map((category) => (
              <View key={category} style={{ gap: 6 }}>
                <Body muted>{category}</Body>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {catalogue.filter((s) => s.category === category).map((s) => (
                    <Chip key={s.name} label={s.name} selected={hasSkill(s.name)}
                      onPress={() => patch({ skills: hasSkill(s.name) ? profile.skills.filter((x) => x.name !== s.name) : [...profile.skills, { name: s.name, category, level: 3 }] })} />
                  ))}
                </View>
              </View>
            ))}
          </View>
        </Card>
      )}

      <Card>
        <View style={{ gap: 12 }}>
          <Heading size={19}>Interests</Heading>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {DOMAINS.map((d) => (
              <Chip key={d} label={d} selected={profile.interests.includes(d)}
                onPress={() => patch({ interests: profile.interests.includes(d) ? profile.interests.filter((x) => x !== d) : [...profile.interests, d] })} />
            ))}
          </View>
        </View>
      </Card>

      <Card>
        <View style={{ gap: 8 }}>
          <Heading size={19}>Availability</Heading>
          <View style={{ flexDirection: 'row', gap: 6 }}>
            <View style={{ width: 38 }} />
            {DAYS.map((d, i) => <Text key={i} style={{ flex: 1, textAlign: 'center', fontWeight: '500', fontSize: 12, color: colors.muted }}>{d}</Text>)}
          </View>
          {SLOTS.map((label, slot) => (
            <View key={label} style={{ flexDirection: 'row', gap: 6, alignItems: 'center' }}>
              <Text style={{ width: 38, fontWeight: '500', color: colors.muted, fontSize: 12 }}>{label}</Text>
              {DAYS.map((_, day) => {
                const on = hasSlot(day, slot);
                return (
                  <Pressable key={day} style={{ flex: 1 }} accessibilityRole="checkbox" accessibilityState={{ checked: on }} accessibilityLabel={`Day ${day + 1} ${label}`}
                    onPress={() => patch({ availability: on ? profile.availability.filter((a) => !(a.day === day && a.slot === slot)) : [...profile.availability, { day, slot }] })}>
                    <View style={{ height: 32, borderWidth: 1, borderColor: on ? colors.ink : colors.borderStrong, borderRadius: 6, backgroundColor: on ? colors.ink : colors.surface }} />
                  </Pressable>
                );
              })}
            </View>
          ))}
        </View>
      </Card>

      {error && <Banner tone="danger" text={error} />}
      {saved && <Banner tone="good" text="Profile saved." />}
      <Button label="Save profile" variant="primary" busy={busy} disabled={!online} onPress={save} />

      <Card panel>
        <View style={{ gap: 12 }}>
          <Heading size={19}>This device</Heading>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Body bold>Dark mode</Body>
            <Switch value={mode === 'dark'} onValueChange={(on) => setMode(on ? 'dark' : 'light')} accessibilityLabel="Dark mode"
              trackColor={{ true: colors.accent, false: colors.borderStrong }} />
          </View>
          <Body muted>
            {biometrics === 'ready' ? 'Biometric unlock is on. The app locks when closed.'
              : biometrics === 'not-enrolled' ? 'Add a fingerprint or face in system settings to lock the app.'
                : 'This device has no biometric sensor, so the app cannot be locked.'}
          </Body>
          <Body muted>{PUSH_LABEL[pushMode]}</Body>
          <Button label="Sign out" variant="danger" onPress={signOut} />
        </View>
      </Card>
    </ScrollView>
  );
}
