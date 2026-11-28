// What the HTTP layer calls. Proposals are made, refined, approved and rejected through the
// LangGraph workflow (graph/), which pauses for a human decision after every proposal. Approval
// and rejection themselves are the unchanged logic in actions.js.
import { conflict } from '../../lib/errors.js';
import { agentQueries } from './queries.js';
import { agentActions } from './actions.js';
import { runner } from './graph/runner.js';

/**
 * Approve and reject go through the workflow when its thread is paused on this proposal. If the
 * thread is busy, the caller is asked to wait. Otherwise (a proposal from before the workflow, or a
 * thread that failed or ended) they run directly, so a pending proposal can always be decided.
 */
async function resumable(proposal) {
  if (!proposal.threadId) return false;
  const { waiting, busy } = await runner.waitingOn(proposal);
  if (busy) throw conflict('The concierge is still working on this proposal. Try again in a moment.');
  return waiting;
}

export const agentCommands = {
  /** Start a workflow. It runs until the first proposal is ready, then waits. Sends nothing. */
  async run(userId, { goal, projectId }) {
    const id = await runner.start(userId, { goal, projectId });
    return agentQueries.proposal(userId, id);
  },

  /** Ask for a change, in words or by fixing a suggested person in a role. Produces a new version. */
  async refine(userId, id, { instruction, pin }) {
    const proposal = await agentQueries.proposal(userId, id);
    if (!proposal.threadId) throw conflict('This proposal was made before the current concierge; start a new one to change it');
    const values = await runner.resume(userId, proposal, { action: 'refine', ...(pin ? { pin } : { instruction }) });
    return agentQueries.proposal(userId, values.proposalId);
  },

  /** The user approves: the workflow resumes and runs the approval logic. */
  async approve(userId, id, body) {
    const proposal = await agentQueries.proposal(userId, id);
    if (!(await resumable(proposal))) return agentActions.approve(userId, id, body);
    const values = await runner.resume(userId, proposal, { action: 'approve', ...body });
    return values.outcome.result;
  },

  async reject(userId, id) {
    const proposal = await agentQueries.proposal(userId, id);
    if (!(await resumable(proposal))) return agentActions.reject(userId, id);
    await runner.resume(userId, proposal, { action: 'reject' });
    return { id, status: 'rejected' };
  },
};
