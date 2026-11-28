// The consequential actions: approving or rejecting a proposal. These are the only code paths that
// turn the concierge's output into real messages, invites and bookings, and they are only ever
// called after a human decides (from the approval node of the workflow graph, or directly for
// proposals made before the graph existed).
import { transaction } from '../../db/index.js';
import { badRequest, conflict, forbidden } from '../../lib/errors.js';
import { slotLabel, nextDateFor, toYmd } from '../../lib/kickoff.js';
import { emit } from '../events/emit.js';
import { usersStore } from '../users/store.js';
import { projectsStore } from '../projects/store.js';
import { createProjectWithTeam } from '../projects/commands.js';
import { teamsStore } from '../teams/store.js';
import { messagesStore } from '../messages/store.js';
import { agentStore } from './store.js';

export const defaultTitle = (domain) => (domain === 'general'
  ? 'Hackathon team'
  : `${domain.charAt(0).toUpperCase()}${domain.slice(1)} hackathon team`);

export const agentActions = {
  async reject(userId, id) {
    const proposal = await agentStore.decide(id, userId, 'rejected');
    if (!proposal) throw conflict('This proposal was already decided or does not exist');
    return { id: proposal.id, status: proposal.status };
  },

  /**
   * The approval gate: the only code path that turns the concierge's output into real actions.
   * `picks` is what the user finally chose to send: [{ role, userId, message }], with any edits to
   * the messages. Each person must be the one this version proposed for that role, so the endpoint
   * cannot be used to message arbitrary users.
   */
  approve(userId, id, { picks, projectTitle, includeKickoff }) {
    return transaction(async (tx) => {
      const proposal = await agentStore.decide(id, userId, 'approved', tx);
      if (!proposal) throw conflict('This proposal was already decided or does not exist');
      const { requirement, roles, kickoff } = proposal.result;

      const seenPeople = new Set();
      const seenRoles = new Set();
      for (const pick of picks) {
        const proposed = roles.find((r) => r.role === pick.role)?.pick;
        if (proposed?.user.id !== pick.userId) throw badRequest(`"${pick.role}" pick is not the person this proposal suggested`);
        if (seenPeople.has(pick.userId)) throw badRequest('The same person is picked for two roles');
        if (seenRoles.has(pick.role)) throw badRequest(`Pick one person for "${pick.role}"`);
        seenPeople.add(pick.userId);
        seenRoles.add(pick.role);
      }

      const requester = await usersStore.findById(userId, tx);

      // Attach to the user's project, or create one from the goal if they started from scratch.
      let projectId = proposal.projectId;
      let teamId;
      if (projectId) {
        const project = await projectsStore.lockById(projectId, tx);
        if (!project || project.ownerId !== userId) throw forbidden('You no longer own this project');
        if (project.status === 'closed') throw conflict('This project is closed');
        teamId = (await teamsStore.findByProject(projectId, tx)).id;
      } else {
        ({ projectId, teamId } = await createProjectWithTeam(tx, {
          ownerId: userId,
          title: projectTitle || defaultTitle(requirement.domain),
          domain: requirement.domain,
          description: proposal.goal,
          teamSize: Math.max(2, Math.min(10, requirement.roles.length + 1)),
          roles: requirement.roles,
        }));
        await agentStore.setProject(id, projectId, tx);
      }
      const { title } = await projectsStore.lockById(projectId, tx);

      // The calendar date is fixed now, so every member's invite file shows the same day.
      const booked = includeKickoff && kickoff ? { day: kickoff.day, slot: kickoff.slot, ymd: toYmd(nextDateFor(kickoff.day)) } : null;
      if (booked) {
        const before = await teamsStore.findById(teamId, tx);
        await teamsStore.setKickoff(teamId, booked, tx);
        // People already on the team are told when a kickoff is set or moved.
        const others = (await teamsStore.activeMemberIds(teamId, tx)).filter((memberId) => memberId !== userId);
        if (others.length && (before.kickoffDay !== booked.day || before.kickoffSlot !== booked.slot)) {
          await emit(tx, {
            type: 'team.kickoff_set', actorId: userId, notify: others, payload: { projectId, teamId },
            title: 'Kickoff scheduled', body: `${title}: first meeting on ${slotLabel(booked)}`,
          });
        }
      }

      let invitesSent = 0;
      for (const pick of picks) {
        // Membership is checked now, not when the proposal was made: someone who has since joined,
        // been invited, asked to join or declined is not contacted again by this approval.
        const member = await teamsStore.member(teamId, pick.userId, tx);
        if (member) continue;
        await teamsStore.upsertMember({ teamId, userId: pick.userId, role: pick.role, status: 'invited' }, tx);
        await messagesStore.create({ fromId: userId, toId: pick.userId, body: pick.message, aiDrafted: true, proposalId: id }, tx);
        // emit() reaches the invitee only after this transaction commits.
        await emit(tx, {
          type: 'team.invite_sent',
          actorId: userId,
          notify: [pick.userId],
          watchers: [userId],
          payload: { projectId, teamId },
          title: `${requester.name} invited you to a team`,
          body: `${title}: join as ${pick.role}${booked ? `. Kickoff ${slotLabel(booked)}` : ''}`,
        });
        invitesSent += 1;
      }
      return { proposalId: id, projectId, teamId, invitesSent, kickoff: booked && { day: booked.day, slot: booked.slot, label: slotLabel(booked) } };
    });
  },
};
