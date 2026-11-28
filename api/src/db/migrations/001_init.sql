-- Quorum schema. Plain PostgreSQL; runs unchanged on hosted Postgres and on the embedded dev database.

CREATE TABLE users (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL,
  email            text NOT NULL UNIQUE,
  password_hash    text NOT NULL,
  bio              text NOT NULL DEFAULT '',
  headline         text NOT NULL DEFAULT '',
  interests        text[] NOT NULL DEFAULT '{}',
  experience_level int  NOT NULL DEFAULT 1 CHECK (experience_level BETWEEN 1 AND 5),
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE skills (
  id       serial PRIMARY KEY,
  name     text NOT NULL UNIQUE,
  category text NOT NULL
);

CREATE TABLE user_skills (
  user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  skill_id int  NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  level    int  NOT NULL DEFAULT 3 CHECK (level BETWEEN 1 AND 5),
  PRIMARY KEY (user_id, skill_id)
);
CREATE INDEX idx_user_skills_skill ON user_skills(skill_id);

-- One row per free slot. day: 0 = Monday .. 6 = Sunday. slot: 0 morning, 1 afternoon, 2 evening.
CREATE TABLE availability (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day     int  NOT NULL CHECK (day BETWEEN 0 AND 6),
  slot    int  NOT NULL CHECK (slot BETWEEN 0 AND 2),
  PRIMARY KEY (user_id, day, slot)
);
CREATE INDEX idx_availability_day_slot ON availability(day, slot);

CREATE TABLE projects (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       text NOT NULL,
  domain      text NOT NULL,
  description text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'full', 'closed')),
  team_size   int  NOT NULL DEFAULT 4 CHECK (team_size BETWEEN 2 AND 10),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_projects_domain_status ON projects(domain, status);
CREATE INDEX idx_projects_created ON projects(created_at DESC);

CREATE TABLE project_roles (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  role       text NOT NULL,
  skills     text[] NOT NULL DEFAULT '{}',
  filled     boolean NOT NULL DEFAULT false
);
CREATE INDEX idx_project_roles_project ON project_roles(project_id);
CREATE INDEX idx_project_roles_skills ON project_roles USING gin(skills);

-- kickoff_day / kickoff_slot: the first meeting the concierge proposed and the owner approved.
CREATE TABLE teams (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  join_code    text NOT NULL UNIQUE,
  kickoff_day  int CHECK (kickoff_day BETWEEN 0 AND 6),
  kickoff_slot int CHECK (kickoff_slot BETWEEN 0 AND 2),
  kickoff_date date, -- fixed when the kickoff is booked
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- status: active (member), invited (owner asked them), requested (they asked owner), declined.
CREATE TABLE team_members (
  team_id    uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       text NOT NULL DEFAULT 'Member',
  status     text NOT NULL CHECK (status IN ('active', 'invited', 'requested', 'declined')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX idx_team_members_user ON team_members(user_id);

-- A proposal is one version of the concierge's plan. Refining it creates a new version and
-- supersedes the old one, so there is always exactly one pending version per thread.
-- Nothing is sent until a version moves pending -> approved.
CREATE TABLE agent_proposals (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id  uuid REFERENCES projects(id) ON DELETE SET NULL,
  root_id     uuid REFERENCES agent_proposals(id) ON DELETE CASCADE,
  version     int  NOT NULL DEFAULT 1,
  goal        text NOT NULL,
  instruction text,
  result      jsonb NOT NULL,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'superseded')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  decided_at  timestamptz
);
CREATE INDEX idx_agent_proposals_user ON agent_proposals(user_id, created_at DESC);
CREATE INDEX idx_agent_proposals_root ON agent_proposals(root_id, version);

-- Audit trail: every step the concierge took to produce a proposal, in order.
CREATE TABLE agent_steps (
  proposal_id uuid NOT NULL REFERENCES agent_proposals(id) ON DELETE CASCADE,
  seq         int  NOT NULL,
  tool        text NOT NULL,
  label       text NOT NULL,
  detail      text NOT NULL,
  mode        text NOT NULL CHECK (mode IN ('code', 'llm', 'rules', 'user')),
  ms          int  NOT NULL DEFAULT 0,
  PRIMARY KEY (proposal_id, seq)
);

CREATE TABLE messages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  proposal_id uuid REFERENCES agent_proposals(id) ON DELETE SET NULL,
  from_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  to_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body        text NOT NULL,
  ai_drafted  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_messages_to ON messages(to_id, created_at DESC);
CREATE INDEX idx_messages_from ON messages(from_id, created_at DESC);

-- The event log. Every state change that someone else should hear about appends one row here, in
-- the same transaction as the change itself. The live stream, the notification inbox and push are
-- all fed from it. `recipients` is everyone allowed to see the event.
CREATE TABLE events (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  type       text NOT NULL,
  actor_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  recipients uuid[] NOT NULL,
  payload    jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_events_recipients ON events USING gin(recipients);

-- Inbox projection of the event log (one row per person who should be alerted).
-- Also what the mobile app polls when a live connection or remote push is unavailable.
CREATE TABLE notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       text NOT NULL,
  title      text NOT NULL,
  body       text NOT NULL,
  data       jsonb NOT NULL DEFAULT '{}',
  read       boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_notifications_user ON notifications(user_id, created_at DESC);

CREATE TABLE device_tokens (
  token      text PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_device_tokens_user ON device_tokens(user_id);
