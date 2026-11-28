import { transaction } from '../../db/index.js';
import { badRequest, unauthorized } from '../../lib/errors.js';
import { usersStore, skillsStore } from './store.js';
import { usersQueries } from './queries.js';

export const usersCommands = {
  async updateProfile(userId, input) {
    // Skills come from a fixed catalogue so matching compares like with like.
    let skillRows;
    if (input.skills) {
      const catalogue = new Map((await skillsStore.all()).map((s) => [s.name.toLowerCase(), s.id]));
      const unknown = input.skills.filter((s) => !catalogue.has(s.name.toLowerCase())).map((s) => s.name);
      if (unknown.length) throw badRequest(`Unknown skills: ${unknown.join(', ')}`);
      const byId = new Map(input.skills.map((s) => [catalogue.get(s.name.toLowerCase()), s.level]));
      skillRows = [...byId].map(([skillId, level]) => ({ skillId, level }));
    }
    await transaction(async (tx) => {
      // Two saves at once would both delete-then-insert the same rows; the row lock makes them queue.
      if (!(await usersStore.lock(userId, tx))) throw unauthorized('This account no longer exists, sign in again');
      await usersStore.updateFields(userId, input, tx);
      if (skillRows) await usersStore.replaceSkills(userId, skillRows, tx);
      if (input.availability) await usersStore.replaceAvailability(userId, input.availability, tx);
    });
    return usersQueries.self(userId);
  },

  saveDeviceToken: (userId, token) => usersStore.saveDeviceToken(userId, token),
  deleteDeviceToken: (userId, token) => usersStore.deleteDeviceToken(userId, token),
};
