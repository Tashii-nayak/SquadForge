import { notFound, unauthorized } from '../../lib/errors.js';
import { usersStore, skillsStore } from './store.js';

export const usersQueries = {
  async self(userId) {
    const user = await usersStore.findSelf(userId);
    // A valid token for an account that no longer exists: tell the client to sign out.
    if (!user) throw unauthorized('This account no longer exists, sign in again');
    return user;
  },

  async publicProfile(userId) {
    const user = await usersStore.findById(userId);
    if (!user) throw notFound('User');
    return user;
  },

  search({ q, skill, page, limit }) {
    return usersStore.search({ q, skill, limit, offset: (page - 1) * limit });
  },

  skills: () => skillsStore.all(),
};
