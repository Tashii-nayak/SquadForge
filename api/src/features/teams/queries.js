import { forbidden, notFound } from '../../lib/errors.js';
import { kickoffIcs, slotLabel } from '../../lib/kickoff.js';
import { projectsStore } from '../projects/store.js';
import { teamsStore } from './store.js';

export const teamsQueries = {
  mine: (userId) => teamsStore.forUser(userId),

  /** Calendar file for the team's kickoff. Members only. */
  async kickoffCalendar(userId, teamId) {
    const team = await teamsStore.findById(teamId);
    if (!team) throw notFound('Team');
    const member = await teamsStore.member(teamId, userId);
    if (member?.status !== 'active' && member?.status !== 'invited') throw forbidden('Only team members can get the kickoff invite');
    if (team.kickoffDay === null) throw notFound('Kickoff');
    const project = await projectsStore.findById(team.projectId);
    const when = { day: team.kickoffDay, slot: team.kickoffSlot };
    return kickoffIcs({
      uid: team.id,
      title: `Kickoff: ${project.title}`,
      description: `First team meeting for ${project.title} (${slotLabel(when)}). Agree on scope and who owns what.`,
      ymd: team.kickoffYmd,
      slot: team.kickoffSlot,
    });
  },
};
