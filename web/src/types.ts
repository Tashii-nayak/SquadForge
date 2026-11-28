export interface Skill { name: string; category: string; level: number }
export interface Slot { day: number; slot: number }

export interface Profile {
  id: string;
  name: string;
  email?: string;
  headline: string;
  bio: string;
  interests: string[];
  experienceLevel: number;
  skills: Skill[];
  availability: Slot[];
}

export interface ProjectRole { id: string; role: string; skills: string[]; filled: boolean }

export interface ProjectSummary {
  id: string;
  title: string;
  domain: string;
  description: string;
  status: 'open' | 'full' | 'closed';
  teamSize: number;
  createdAt: string;
  owner: { id: string; name: string };
  teamId: string;
  roles: ProjectRole[];
  memberCount: number;
}

export type MemberStatus = 'active' | 'invited' | 'requested' | 'declined';
export interface Member { userId: string; name: string; headline: string; role: string; status: MemberStatus }

export interface ProjectDetail extends ProjectSummary {
  isOwner: boolean;
  myStatus: MemberStatus | null;
  joinCode: string | null;
  kickoff: { day: number; slot: number; label: string } | null;
  members: Member[];
}

export interface TeamSummary {
  teamId: string;
  projectId: string;
  title: string;
  domain: string;
  projectStatus: string;
  teamSize: number;
  role: string;
  status: MemberStatus;
  isOwner: boolean;
  memberCount: number;
  pendingRequests: number;
}

export interface Paged<T> { items: T[]; page: number; hasMore: boolean }

export interface MatchedSkill { skill: string; credit: number; via: string | null }

export interface Match {
  user: { id: string; name: string; headline: string; experienceLevel: number; skills: string[] };
  /** Individual fit for the role, 0 to 1. */
  fit: number;
  parts: { skill: number; interest: number; experience: number };
  matched: MatchedSkill[];
  reasons: string[];
  draft?: string;
}

export interface Kickoff extends Slot { available: number; total: number; forAll: boolean; label: string }

export interface TeamFit {
  score: number;
  parts: { fit: number; schedule: number; coverage: number };
  commonSlots: Slot[];
  coverage: { skill: string; credit: number; via: string | null; by: string | null }[];
  /** "day:slot" -> how many of the team (including you) are free then. */
  slotCounts: Record<string, number>;
  /** Everyone on the proposed team including you; `posted` is how many of them have shared availability. */
  people: number;
  posted: number;
  considered: number;
}

export interface Constraints {
  minExperience: number | null;
  weekendsOnly: boolean;
  exclude: string[];
  pins: Record<string, string>;
  tone: 'friendly' | 'formal' | 'short';
}

export interface Step { tool: string; label: string; detail: string; mode: 'code' | 'llm' | 'rules' | 'user'; ms: number }

export interface ProposalRole { role: string; skills: string[]; pick: Match | null; alternates: Match[] }

export interface EvaluationIssue { code: string; message: string; role?: string; skill?: string; fixable: boolean; hint?: string | null }

export interface Evaluation {
  satisfied: boolean;
  checks: {
    roles: { filled: number; total: number; open: string[] };
    skills: { covered: number; total: number; partial: { skill: string; via: string | null }[]; missing: string[] };
    schedule: { sharedSlots: number; kickoff: { label: string; forAll: boolean } | null; unposted: string[] };
    constraints: { ok: boolean; violations: string[] };
    interest: { interested: number; of: number } | null;
  };
  issues: EvaluationIssue[];
}

export interface AgentSummary {
  model: string | null;
  decidedBy: 'llm' | 'rules' | 'mixed';
  turns: number;
  toolCalls: number;
  refinementRounds: number;
  stopReason: string | null;
}

export interface ProposalResult {
  requirement: { domain: string; roles: { role: string; skills: string[] }[] };
  constraints: Constraints;
  roles: ProposalRole[];
  team: TeamFit;
  kickoff: Kickoff | null;
  roleSplit: { userId: string; name: string; role: string; responsibilities: string[] }[];
  nextSteps: string[];
  weights: { fit: { skill: number; interest: number; experience: number }; team: { fit: number; schedule: number; coverage: number } };
  llmUsed: boolean;
  evaluation?: Evaluation;
  limitations?: string[];
  assumptions?: string[];
  agent?: AgentSummary;
}

export interface Proposal {
  id: string;
  threadId: string | null;
  rootId: string;
  version: number;
  goal: string;
  instruction: string | null;
  projectId: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'superseded';
  result: ProposalResult;
  steps: Step[];
  createdAt: string;
}

export interface ProposalVersion { id: string; version: number; instruction: string | null; status: string; teamScore: number | null; createdAt: string }

export interface Notification {
  id: string;
  type: string;
  title: string;
  body: string;
  data: { projectId?: string; teamId?: string };
  read: boolean;
  createdAt: string;
}

export interface Message {
  id: string;
  body: string;
  aiDrafted: boolean;
  createdAt: string;
  otherUser: { id: string; name: string; headline: string };
}

export interface Dashboard {
  counts: {
    students: number;
    openProjects: number;
    myTeams: number;
    pendingInvites: number;
    requestsToReview: number;
  };
  skillMarket: { name: string; demand: number; supply: number }[];
  teamGaps: { projectId: string; title: string; role: string; skills: string[] }[];
  recentStudents: {
    id: string;
    name: string;
    email?: string;
    createdAt?: string;
    skills: string[];
  }[];
}