// Runs the workflow graph for HTTP requests: starts threads, resumes paused ones, and keeps the
// agent_threads row in step with the graph.
import { Command } from '@langchain/langgraph';
import { db } from '../../../db/index.js';
import { AppError, conflict, forbidden, notFound, unauthorized } from '../../../lib/errors.js';
import { logger } from '../../../lib/logger.js';
import { usersStore } from '../../users/store.js';
import { projectsStore } from '../../projects/store.js';
import { teamsStore } from '../../teams/store.js';
import { PostgresCheckpointSaver } from './checkpointer.js';
import { buildGraph } from './graph.js';

const RECURSION_LIMIT = 80;
/**
 * Time budget for one run. The agent stops choosing new steps once it is spent and the writing step
 * switches to templates when little is left, so a run finishes on its own well inside the HTTP
 * timeout. The abort is only a backstop for a call that hangs despite its own timeout.
 */
let timeBudgetMs = 60_000;
let abortAfterMs = timeBudgetMs + 90_000;

export const checkpointer = new PostgresCheckpointSaver();
export const graph = buildGraph(checkpointer);

const unavailable = () => new AppError(503, 'agent_unavailable', 'The concierge could not finish just now. Nothing was sent; please try again.');

async function ownedProject(userId, projectId) {
  if (!projectId) return null;
  const project = await projectsStore.findById(projectId);
  if (!project) throw notFound('Project');
  if (project.owner.id !== userId) throw forbidden('You can only build a team for your own project');
  return project;
}

/** Run the graph until it pauses for a decision or ends. */
async function drive(threadId, input, checkpointId = null) {
  const deadline = Date.now() + timeBudgetMs;
  const configurable = { thread_id: threadId, deadline, ...(checkpointId ? { checkpoint_id: checkpointId } : {}) };
  try {
    await graph.invoke(input, { configurable, recursionLimit: RECURSION_LIMIT, signal: AbortSignal.timeout(abortAfterMs) });
    const snapshot = await graph.getState({ configurable: { thread_id: threadId } });
    const waiting = snapshot.tasks.some((t) => t.interrupts?.length);
    return { values: snapshot.values, waiting, checkpointId: snapshot.config.configurable.checkpoint_id };
  } finally {
    checkpointer.release(threadId);
  }
}

async function settle(threadId, run) {
  if (run.waiting) {
    await db.query(
      "UPDATE agent_threads SET status = 'waiting', current_proposal_id = $2, waiting_checkpoint_id = $3, updated_at = now() WHERE id = $1",
      [threadId, run.values.proposalId, run.checkpointId],
    );
  } else {
    await db.query("UPDATE agent_threads SET status = 'done', waiting_checkpoint_id = NULL, updated_at = now() WHERE id = $1", [threadId]);
    // A finished thread is never resumed; its proposals and step log are kept, the graph state is not.
    await checkpointer.deleteThread(threadId);
  }
}

const rebuild = (e) => new AppError(e.status, e.code, e.message, e.details ?? undefined);

export const runner = {
  /** Test seam. */
  setTimeBudget(ms, abortMs = ms + 90_000) {
    timeBudgetMs = ms;
    abortAfterMs = abortMs;
  },

  /**
   * Whether the thread of `proposal` is paused on exactly that proposal. When it is not (the thread
   * failed, ended, or a crashed run left a newer version behind), the proposal can still be approved
   * or rejected directly, so no pending proposal is ever stranded.
   */
  async waitingOn(proposal) {
    const { rows } = await db.query('SELECT status, current_proposal_id AS "current" FROM agent_threads WHERE id = $1', [proposal.threadId]);
    const thread = rows[0];
    if (!thread) return { waiting: false, busy: false };
    return { waiting: thread.status === 'waiting' && thread.current === proposal.id, busy: thread.status === 'running' && thread.current === proposal.id };
  },

  /** Start a workflow. Returns the id of the first proposal, which is waiting for approval. */
  async start(userId, { goal, projectId }) {
    const requester = await usersStore.findById(userId);
    if (!requester) throw unauthorized('This account no longer exists, sign in again');
    const project = await ownedProject(userId, projectId);
    // People already on (or invited to) the team are never suggested again.
    const existing = project ? (await teamsStore.members(project.teamId)).map((m) => m.userId) : [];
    const { rows } = await db.query('INSERT INTO agent_threads (user_id, project_id) VALUES ($1, $2) RETURNING id', [userId, projectId ?? null]);
    const threadId = rows[0].id;
    try {
      const run = await drive(threadId, { userId, projectId: projectId ?? null, goal, baseExcludeIds: [...new Set([userId, ...existing])] });
      if (!run.waiting || !run.values.proposalId) throw new Error('the workflow ended without a proposal');
      await settle(threadId, run);
      return run.values.proposalId;
    } catch (err) {
      await db.query("UPDATE agent_threads SET status = 'failed', updated_at = now() WHERE id = $1", [threadId]).catch(() => {});
      await checkpointer.deleteThread(threadId).catch(() => {});
      if (err instanceof AppError) throw err;
      logger.error('agent_run_failed', { threadId, error: err.message });
      throw unavailable();
    }
  },

  /**
   * Resume a paused workflow with the user's decision on `proposal`.
   * @param decision { action: 'refine', instruction | pin } | { action: 'approve', picks, ... } | { action: 'reject' }
   * @returns the graph's final values
   */
  async resume(userId, proposal, decision) {
    // Claim the thread: it must be waiting on exactly this proposal. A crashed run's claim expires.
    const { rows } = await db.query(
      `UPDATE agent_threads SET status = 'running', updated_at = now()
       WHERE id = $1 AND user_id = $2 AND current_proposal_id = $3
         AND (status = 'waiting' OR (status = 'running' AND updated_at < now() - interval '3 minutes'))
       RETURNING waiting_checkpoint_id`,
      [proposal.threadId, userId, proposal.id],
    );
    if (!rows.length) {
      if (proposal.status !== 'pending') throw conflict('This proposal was already decided or replaced by a newer version');
      const { busy } = await this.waitingOn(proposal);
      throw conflict(busy
        ? 'The concierge is still working on a change to this proposal. Try again in a moment.'
        : 'This proposal can no longer be changed. You can still approve or reject it, or start a new one.');
    }
    const threadId = proposal.threadId;
    let run;
    try {
      run = await drive(threadId, new Command({ resume: decision }), rows[0].waiting_checkpoint_id);
    } catch (err) {
      // The thread goes back to waiting at the same checkpoint; the proposal is untouched.
      await db.query("UPDATE agent_threads SET status = 'waiting', updated_at = now() WHERE id = $1", [threadId]).catch(() => {});
      if (err instanceof AppError) throw err;
      logger.error('agent_resume_failed', { threadId, error: err.message });
      throw unavailable();
    }
    await settle(threadId, run);
    if (run.waiting && run.values.lastError) throw rebuild(run.values.lastError);
    return run.values;
  },

  /** Where a thread stands (for the UI and for tests). */
  async status(threadId) {
    const { rows } = await db.query('SELECT id, user_id AS "userId", status, current_proposal_id AS "currentProposalId", waiting_checkpoint_id AS "waitingCheckpointId" FROM agent_threads WHERE id = $1', [threadId]);
    return rows[0] ?? null;
  },
};
