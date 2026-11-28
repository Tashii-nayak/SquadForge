// Native offline screen. The web layer is served from a remote URL, so without a network the
// WebView has nothing to show. This screen renders the data the web layer cached earlier.
import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { cacheGet, type Cached } from '../native/cache';
import { useTheme } from '../theme';
import type { CachedProject, CachedTeam } from '../types';
import { Banner, Card, Body, Button, Chip, Heading } from '../components/ui';

function ago(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.round(minutes / 60)} h ago`;
}

export function OfflineScreen({ onRetry }: { onRetry: () => void }) {
  const { colors } = useTheme();
  const [feed, setFeed] = useState<Cached<CachedProject[]> | null>(null);
  const [teams, setTeams] = useState<Cached<CachedTeam[]> | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    Promise.all([cacheGet<CachedProject[]>('feed'), cacheGet<CachedTeam[]>('teams')]).then(([f, t]) => {
      setFeed(f);
      setTeams(t);
      setLoaded(true);
    });
  }, []);

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.bg }} contentContainerStyle={{ padding: 16, gap: 16 }}>
      <Banner tone="warn" text={`You are offline. Showing saved data${feed ? ` from ${ago(feed.savedAt)}` : ''}. Joining and messaging need a connection.`} />
      <Button label="Try again" onPress={onRetry} />

      {teams && teams.data.length > 0 && (
        <View style={{ gap: 10 }}>
          <Heading size={20}>My teams</Heading>
          {teams.data.map((team) => (
            <Card key={team.teamId}>
              <Body bold>{team.title}</Body>
              <Body muted>{team.role} · {team.memberCount}/{team.teamSize} members</Body>
            </Card>
          ))}
        </View>
      )}

      <Heading size={20}>Projects</Heading>
      {loaded && !feed && <Body muted>Nothing saved yet. Open the app once while online and the latest projects will be kept for offline use.</Body>}
      {feed?.data.map((project) => (
        <Card key={project.id}>
          <View style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row' }}><Chip label={project.domain} /></View>
            <Body bold>{project.title}</Body>
            <Body muted>{project.description}</Body>
            <Body muted>{project.owner.name} · {project.memberCount}/{project.teamSize} members</Body>
          </View>
        </Card>
      ))}
    </ScrollView>
  );
}
