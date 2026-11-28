// Deterministic evaluation of the current team against what the user asked for. Business rules,
// so this is code, not the model. The agent reads the result and decides what to do about it.
import { slotLabel } from '../../../lib/kickoff.js';
import { LIMITS } from './state.js';

/**
 * @returns {
 *   satisfied, checks: { roles, skills, schedule, constraints, interest },
 *   issues: [{ code, message, role?, skill?, fixable, hint? }]
 * }
 */
export function evaluateTeam(state) {
  const { plan, team, kickoff, pools, requester, strategiesTried } = state;
  const { requirement, constraints } = plan;
  const issues = [];
  const tried = new Set(strategiesTried);
  const roles = team?.roles ?? requirement.roles.map((r) => ({ ...r, pick: null, alternates: [] }));
  const picks = roles.filter((r) => r.pick);

  // Roles.
  const open = roles.filter((r) => !r.pick).map((r) => r.role);
  for (const role of open) {
    const pool = pools[role];
    const searchedWide = pool?.searches.some((s) => s.includes('related'));
    if (!pool) issues.push({ code: 'unfilled_role', role, message: `${role}: not searched yet`, fixable: true, hint: `search_candidates for ${role}` });
    else if (pool.candidates.length) issues.push({ code: 'unfilled_role', role, message: `${role}: everyone who fits is already in another role`, fixable: !tried.has('match:8'), hint: 'match_team with a larger breadth, or search for more people for this role' });
    else issues.push({ code: 'unfilled_role', role, message: `${role}: nobody with these skills meets your constraints`, fixable: !searchedWide, hint: searchedWide ? null : 'search_candidates with includeRelated' });
  }

  // Skills across the team.
  const coverage = team?.team.coverage ?? [];
  const missing = coverage.filter((c) => c.credit === 0).map((c) => c.skill);
  const partial = coverage.filter((c) => c.credit > 0 && c.credit < 1).map((c) => ({ skill: c.skill, via: c.via }));
  for (const skill of missing) {
    const role = requirement.roles.find((r) => r.skills.includes(skill))?.role;
    const triedFocus = [...tried].some((t) => t.startsWith(`search:${role}:focus`) && t.includes(skill));
    // A broad search (all the role's skills plus related ones) that found nobody at all means a
    // narrower search cannot find anyone either: a dead end, not something to retry.
    const pool = role ? pools[role] : null;
    const deadEnd = Boolean(pool && !pool.candidates.length && pool.searches.some((x) => x.startsWith('all skills') && x.includes('related')));
    issues.push({ code: 'missing_skill', skill, role, message: `Nobody on the team has ${skill}`, fixable: Boolean(role) && !triedFocus && !deadEnd, hint: role && !deadEnd ? `search_candidates for ${role} with focusSkills [${skill}]` : null });
  }

  // Schedule.
  const shared = team?.team.commonSlots ?? [];
  const unposted = picks.filter((r) => !(pools[r.role]?.candidates.find((c) => c.id === r.pick.user.id)?.availability.length)).map((r) => r.pick.user.name.split(' ')[0]);
  const requesterPosted = Boolean(requester?.availability?.length);
  if (picks.length && requesterPosted && !shared.length && !unposted.length) {
    const triedSlots = [...tried].some((t) => t.includes('shares a slot'));
    issues.push({ code: 'no_shared_slot', message: constraints.weekendsOnly ? 'The team has no weekend slot in common' : 'The team has no free slot in common', fixable: !triedSlots, hint: 'search_candidates with sharingSlotsWithRequester for each role, then match_team' });
  }
  if (unposted.length) issues.push({ code: 'availability_unknown', message: `${unposted.join(', ')} ${unposted.length === 1 ? 'has' : 'have'} not shared availability`, fixable: false });
  if (!requesterPosted && picks.length) issues.push({ code: 'availability_unknown', message: 'You have not shared your availability, so the schedule cannot be checked against yours', fixable: false });

  // Explicit constraints. The tools enforce these, so a violation here is a bug, and it is blocking.
  const violations = [];
  for (const r of picks) {
    const pinnedForRole = constraints.pins[r.role] === r.pick.user.id;
    if (constraints.minExperience && r.pick.user.experienceLevel < constraints.minExperience && !pinnedForRole) violations.push(`${r.pick.user.name} is below level ${constraints.minExperience}`);
    if (constraints.exclude.includes(r.pick.user.id)) violations.push(`${r.pick.user.name} was asked to be left out`);
  }
  for (const [role, userId] of Object.entries(constraints.pins)) {
    const r = roles.find((x) => x.role === role);
    if (r && r.pick && r.pick.user.id !== userId) violations.push(`Your fixed choice for ${role} was not used`);
  }
  if (constraints.weekendsOnly && kickoff && kickoff.day < 5) violations.push('The kickoff is not on a weekend');
  for (const v of violations) issues.push({ code: 'constraint_violation', message: v, fixable: false });

  // Compatibility: how many of the team share an interest in the project's domain.
  const domain = requirement.domain;
  const interested = domain === 'general' ? null : picks.filter((r) => r.pick.reasons.some((x) => x === `Interested in ${domain}`)).length;
  if (interested !== null && picks.length && interested / picks.length < 0.5) {
    issues.push({ code: 'low_interest', message: `Only ${interested} of ${picks.length} picks listed ${domain} as an interest`, fixable: false });
  }

  const blocking = issues.filter((i) => ['unfilled_role', 'missing_skill', 'no_shared_slot', 'constraint_violation'].includes(i.code));
  return {
    satisfied: blocking.length === 0,
    checks: {
      roles: { filled: picks.length, total: roles.length, open },
      skills: { covered: coverage.filter((c) => c.credit === 1).length, total: coverage.length, partial, missing },
      schedule: { sharedSlots: shared.length, kickoff: kickoff ? { label: slotLabel(kickoff), forAll: kickoff.forAll } : null, unposted },
      constraints: { ok: violations.length === 0, violations },
      interest: interested === null ? null : { interested, of: picks.length },
    },
    issues,
    canImprove: blocking.some((i) => i.fixable),
    round: state.evaluationsDone + 1,
    maxRounds: LIMITS.maxEvaluations,
  };
}

export function summariseEvaluation(evaluation) {
  if (evaluation.satisfied) {
    const notes = evaluation.issues.map((i) => i.message);
    return `Meets every requirement${notes.length ? `; note: ${notes.join('; ')}` : ''}`;
  }
  const blocking = evaluation.issues.filter((i) => ['unfilled_role', 'missing_skill', 'no_shared_slot', 'constraint_violation'].includes(i.code));
  return `${blocking.length} issue${blocking.length === 1 ? '' : 's'}: ${blocking.map((i) => i.message).join('; ')}`;
}
