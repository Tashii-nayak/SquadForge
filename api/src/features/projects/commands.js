import { transaction } from '../../db/index.js';
import { teamsStore } from '../teams/store.js';
import { generateJoinCode } from '../teams/commands.js';
import { projectsStore } from './store.js';
import { projectsQueries } from './queries.js';

/** Create a project, its roles and its team (owner as first member) atomically. */
export async function createProjectWithTeam(tx, { ownerId, title, domain, description, teamSize, roles }) {
  const projectId = await projectsStore.create({ ownerId, title, domain, description, teamSize }, tx);
  await projectsStore.addRoles(projectId, roles, tx);
  const teamId = await teamsStore.create(projectId, generateJoinCode(), tx);
  await teamsStore.upsertMember({ teamId, userId: ownerId, role: 'Owner', status: 'active' }, tx);
  return { projectId, teamId };
}

export const projectsCommands = {
  async create(ownerId, input) {
    const { projectId } = await transaction((tx) => createProjectWithTeam(tx, { ownerId, ...input }));
    return projectsQueries.detail(projectId, ownerId);
  },
};
