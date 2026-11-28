import { randomInt } from 'node:crypto';
import { transaction } from '../../db/index.js';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { emit } from '../events/emit.js';
import { projectsStore } from '../projects/store.js';
import { usersStore } from '../users/store.js';
import { teamsStore } from './store.js';

// No 0/O or 1/I so a code read aloud or typed by hand is unambiguous.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateJoinCode(length = 8) {
  let code = '';
  for (let i = 0; i < length; i += 1) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/**
 * Make a user an active member. Must run inside a transaction that holds the project row lock,
 * which is what makes the capacity check safe under concurrent joins.
 */
async function activate(tx, { project, teamId, userId, role }) {
  if (project.status === 'closed') throw conflict('This project is closed');
  const count = await teamsStore.activeCount(teamId, tx);
  if (count >= project.teamSize) throw conflict('This team is already full');
  await teamsStore.upsertMember({ teamId, userId, role, status: 'active' }, tx);
  await projectsStore.markRoleFilled(project.id, role, tx);
  if (count + 1 >= project.teamSize) await projectsStore.setStatus(project.id, 'full', tx);
}

async function loadLocked(tx, teamId) {
  const team = await teamsStore.findById(teamId, tx);
  if (!team) throw notFound('Team');
  const project = await projectsStore.lockById(team.projectId, tx);
  return { team, project };
}

export const teamsCommands = {
  /** QR / code join: instant membership, as long as there is an open slot. */
  joinByCode(userId, rawCode) {
    const code = rawCode.trim().toUpperCase();
    return transaction(async (tx) => {
      const team = await teamsStore.findByJoinCode(code, tx);
      if (!team) throw notFound('Team for this code');
      const project = await projectsStore.lockById(team.projectId, tx);
      const existing = await teamsStore.member(team.id, userId, tx);
      if (existing?.status === 'active') return { teamId: team.id, projectId: project.id, alreadyMember: true };
      await activate(tx, { project, teamId: team.id, userId, role: existing?.role || 'Member' });
      const joiner = await usersStore.findById(userId, tx);
      await emit(tx, {
        type: 'team.member_joined',
        actorId: userId,
        notify: [project.ownerId],
        watchers: await teamsStore.activeMemberIds(team.id, tx),
        payload: { projectId: project.id, teamId: team.id },
        title: 'New teammate',
        body: `${joiner.name} joined ${project.title} with the team code`,
      });
      return { teamId: team.id, projectId: project.id, alreadyMember: false };
    });
  },

  requestToJoin(userId, projectId, role) {
    return transaction(async (tx) => {
      const project = await projectsStore.lockById(projectId, tx);
      if (!project) throw notFound('Project');
      if (project.status !== 'open') throw conflict('This project is not accepting requests');
      if (project.ownerId === userId) throw conflict('You own this project');
      if (role) {
        // The role is shown on the team page, so it must be one the project actually lists.
        const open = await projectsStore.openRoleNames(projectId, tx);
        if (!open.includes(role)) throw badRequest('Pick one of the open roles for this project');
      }
      const team = await teamsStore.findByProject(projectId, tx);
      const existing = await teamsStore.member(team.id, userId, tx);
      if (existing?.status === 'active') throw conflict('You are already on this team');
      if (existing?.status === 'requested') throw conflict('You have already asked to join');
      if (existing?.status === 'invited') throw conflict('You already have an invite, accept it instead');
      await teamsStore.upsertMember({ teamId: team.id, userId, role: role || 'Member', status: 'requested' }, tx);
      const requester = await usersStore.findById(userId, tx);
      await emit(tx, {
        type: 'team.join_requested',
        actorId: userId,
        notify: [project.ownerId],
        payload: { projectId, teamId: team.id, userId },
        title: 'Join request',
        body: `${requester.name} wants to join ${project.title}${role ? ` as ${role}` : ''}`,
      });
    });
  },

  /** Owner approves or declines a join request. */
  decideRequest(ownerId, teamId, memberId, approve) {
    return transaction(async (tx) => {
      const { team, project } = await loadLocked(tx, teamId);
      if (project.ownerId !== ownerId) throw forbidden('Only the project owner can decide requests');
      const member = await teamsStore.member(team.id, memberId, tx);
      if (member?.status !== 'requested') throw badRequest('There is no pending request from this user');
      if (approve) await activate(tx, { project, teamId: team.id, userId: memberId, role: member.role });
      else await teamsStore.setStatus(team.id, memberId, 'declined', tx);
      await emit(tx, {
        type: approve ? 'team.request_approved' : 'team.request_declined',
        actorId: ownerId,
        notify: [memberId],
        watchers: approve ? await teamsStore.activeMemberIds(team.id, tx) : [],
        payload: { projectId: project.id, teamId: team.id },
        title: approve ? 'Request accepted' : 'Request declined',
        body: approve ? `You are now on the team for ${project.title}` : `Your request to join ${project.title} was declined`,
      });
    });
  },

  /** Invitee accepts or declines an invite created by an approved proposal. */
  respondToInvite(userId, teamId, accept) {
    return transaction(async (tx) => {
      const { team, project } = await loadLocked(tx, teamId);
      const member = await teamsStore.member(team.id, userId, tx);
      if (member?.status !== 'invited') throw badRequest('You have no pending invite for this team');
      if (accept) await activate(tx, { project, teamId: team.id, userId, role: member.role });
      else await teamsStore.setStatus(team.id, userId, 'declined', tx);
      const invitee = await usersStore.findById(userId, tx);
      await emit(tx, {
        type: accept ? 'team.invite_accepted' : 'team.invite_declined',
        actorId: userId,
        notify: [project.ownerId],
        watchers: accept ? await teamsStore.activeMemberIds(team.id, tx) : [],
        payload: { projectId: project.id, teamId: team.id },
        title: accept ? 'Invite accepted' : 'Invite declined',
        body: `${invitee.name} ${accept ? 'joined' : 'declined to join'} ${project.title}`,
      });
    });
  },
};
