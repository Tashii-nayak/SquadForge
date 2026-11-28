-- LangGraph agent workflow: one row per workflow thread, plus the graph's own checkpoints.

-- A thread is one concierge conversation: a first run and any refinements, until it is approved or
-- rejected. `status` doubles as a lock: a request must move it waiting -> running before resuming,
-- so two requests can never drive the same thread at once.
CREATE TABLE agent_threads (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id          uuid REFERENCES projects(id) ON DELETE SET NULL,
  status              text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'waiting', 'done', 'failed')),
  current_proposal_id uuid REFERENCES agent_proposals(id) ON DELETE SET NULL,
  -- The checkpoint the thread is paused at. Every resume starts from exactly this checkpoint, so a
  -- resume that fails halfway leaves the thread where it was, still waiting for a decision.
  waiting_checkpoint_id text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_agent_threads_user ON agent_threads(user_id, updated_at DESC);

ALTER TABLE agent_proposals ADD COLUMN thread_id uuid REFERENCES agent_threads(id) ON DELETE SET NULL;
CREATE INDEX idx_agent_proposals_thread ON agent_proposals(thread_id);

-- LangGraph checkpoints, written by PostgresCheckpointSaver. Values are serialized by LangGraph's
-- own serializer and stored as text, so the tables work the same on hosted and embedded Postgres.
CREATE TABLE graph_checkpoints (
  thread_id            text NOT NULL,
  checkpoint_ns        text NOT NULL DEFAULT '',
  checkpoint_id        text NOT NULL,
  parent_checkpoint_id text,
  checkpoint           text NOT NULL,
  metadata             text NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
);

CREATE TABLE graph_writes (
  thread_id     text NOT NULL,
  checkpoint_ns text NOT NULL DEFAULT '',
  checkpoint_id text NOT NULL,
  task_id       text NOT NULL,
  idx           int  NOT NULL,
  channel       text NOT NULL,
  value         text NOT NULL,
  task_path     text NOT NULL DEFAULT '',
  PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
);
