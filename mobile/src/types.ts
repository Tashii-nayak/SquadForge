export interface Profile {
  id: string;
  name: string;
  email?: string;
  headline: string;
  bio: string;
  interests: string[];
  experienceLevel: number;
  skills: { name: string; category: string; level: number }[];
  availability: { day: number; slot: number }[];
}

export interface CachedProject {
  id: string;
  title: string;
  domain: string;
  description: string;
  owner: { name: string };
  memberCount: number;
  teamSize: number;
}

export interface CachedTeam { teamId: string; title: string; role: string; status: string; memberCount: number; teamSize: number }

export interface AppNotification { id: string; type: string; title: string; body: string; data: { projectId?: string }; read: boolean; createdAt: string }
