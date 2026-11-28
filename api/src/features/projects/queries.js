import { notFound } from '../../lib/errors.js';
import { slotLabel } from '../../lib/kickoff.js';
import { teamsStore } from '../teams/store.js';
import { projectsStore } from './store.js';

export const projectsQueries = {
  list({ q, domain, skill, status, page, limit }) {
    return projectsStore.list({ q, domain, skill, status, limit, offset: (page - 1) * limit });
  },

  /** Project page. What the viewer sees of the team depends on who they are. */
  async detail(projectId, viewerId) {
    const project = await projectsStore.findById(projectId);
    if (!project) throw notFound('Project');
    const [team, members] = await Promise.all([teamsStore.findByProject(projectId), teamsStore.members(project.teamId)]);
    const isOwner = project.owner.id === viewerId;
    const mine = members.find((m) => m.userId === viewerId);
    const isActiveMember = mine?.status === 'active';
    const involved = isActiveMember || mine?.status === 'invited';
    const kickoff = team.kickoffDay === null ? null : { day: team.kickoffDay, slot: team.kickoffSlot };
    return {
      ...project,
      isOwner,
      myStatus: mine?.status || null,
      // The join code is a capability: only people already on the team may see and share it.
      joinCode: isActiveMember ? team.joinCode : null,
      // The meeting time is for the team and the people invited to it.
      kickoff: involved && kickoff ? { ...kickoff, label: slotLabel(kickoff) } : null,
      // Pending invites and requests are the owner's business only.
      members: members.filter((m) => m.status === 'active' || (isOwner && m.status !== 'declined')),
    };
  },
};
