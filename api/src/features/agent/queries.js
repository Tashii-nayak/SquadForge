import { notFound } from '../../lib/errors.js';
import { agentStore } from './store.js';

export const agentQueries = {
  async proposal(userId, id) {
    const proposal = await agentStore.findForUser(id, userId);
    if (!proposal) throw notFound('Proposal');
    return proposal;
  },

  list: (userId) => agentStore.listForUser(userId),

  async history(userId, id) {
    const proposal = await this.proposal(userId, id);
    return agentStore.history(proposal.rootId, userId);
  },
};
