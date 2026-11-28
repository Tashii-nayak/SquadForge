// The agent's tools. Each one wraps existing backend logic (the candidate search in users/store,
// the scorer and optimiser in team.js, the kickoff chooser), validates its input with zod, and
// returns two things: a short summary the model reads, and a state update for the graph.
//
// None of them writes to the database or contacts anyone. Contacting people only happens in the
// approval node, after a human approves.
import { tool } from '@langchain/core/tools';
import { z } from 'zod';
import { slotLabel } from '../../../lib/kickoff.js';
import { usersStore } from '../../users/store.js';
import { withRelated } from '../skillGraph.js';
import { rankForRole, optimiseTeam, chooseKickoff, TOP_K } from '../team.js';
import { LIMITS } from './state.js';

const percent = (n) => `${Math.round(n * 100)}%`;
const firstName = (name) => name.split(' ')[0];
/** Names are user-supplied text: only a letters-only first name is ever shown to the model. */
const safeName = (name) => firstName(name).replace(/[^\p{L}'-]/gu, '').slice(0, 30) || 'Student';

/** The fields the matcher needs, and nothing else (no email, no bio). */
const compact = (p) => ({
  id: p.id,
  name: p.name,
  headline: p.headline,
  experienceLevel: p.experienceLevel,
  interests: p.interests,
  skills: p.skills.map((s) => ({ name: s.name })),
  availability: p.availability.map((a) => ({ day: a.day, slot: a.slot })),
});

const toMatch = (m) => m && {
  user: {
    id: m.candidate.id,
    name: m.candidate.name,
    headline: m.candidate.headline,
    experienceLevel: m.candidate.experienceLevel,
    skills: m.candidate.skills.map((s) => s.name),
  },
  fit: m.fit,
  parts: m.parts,
  matched: m.matched,
  reasons: m.reasons,
};

class ToolError extends Error {}

const searchSchema = z.object({
  role: z.string().min(1).max(50).describe('One of the roles in the plan, spelled exactly as given'),
  focusSkills: z.array(z.string().min(1).max(40)).max(3).optional()
    .describe('Search only for these skills of the role (for a skill the team is missing). Defaults to all of the role\'s skills'),
  includeRelated: z.boolean().default(true).describe('Also find people with closely related skills (they earn half credit)'),
  sharingSlotsWithRequester: z.boolean().default(false)
    .describe('Only people free in at least one slot the requester is also free in. Use when the team has no time to meet'),
  limit: z.number().int().min(10).max(100).default(40).describe('How many candidates to fetch'),
}).strict();

const detailsSchema = z.object({
  userIds: z.array(z.string().uuid()).min(1).max(5).describe('Ids of candidates already found by search_candidates'),
}).strict();

const matchSchema = z.object({
  breadth: z.number().int().min(3).max(8).default(TOP_K)
    .describe(`How many of the best candidates per role to combine (default ${TOP_K}). Larger looks at more teams`),
}).strict();

const emptySchema = z.object({}).strict();

const finishSchema = z.object({
  rationale: z.string().min(1).max(400).describe('Why the team is ready, or why nothing more can improve it'),
}).strict();

/**
 * Build the tools for one step. `ctx.state` is a working copy of the graph state that the tools
 * read and update in order, so a batch like [search, match] sees the search's result.
 */
export function makeTools(ctx) {
  const plan = () => ctx.state.plan;
  const constraints = () => ctx.state.plan.constraints;
  const findRole = (name) => {
    const role = plan().requirement.roles.find((r) => r.role.toLowerCase() === name.toLowerCase());
    if (!role) throw new ToolError(`There is no role called "${name}". Roles: ${plan().requirement.roles.map((r) => r.role).join(', ')}`);
    return role;
  };
  const candidateById = (id) => {
    for (const pool of Object.values(ctx.state.pools)) {
      const found = pool.candidates.find((c) => c.id === id);
      if (found) return found;
    }
    return null;
  };

  const searchCandidates = tool(async ({ role: roleName, focusSkills, includeRelated, sharingSlotsWithRequester, limit }) => {
    const role = findRole(roleName);
    // The agent may narrow a search, never change what was asked for.
    let skills = role.skills;
    if (focusSkills?.length) {
      const allowed = new Map(role.skills.map((s) => [s.toLowerCase(), s]));
      const bad = focusSkills.filter((s) => !allowed.has(s.toLowerCase()));
      if (bad.length) throw new ToolError(`${bad.join(', ')} ${bad.length === 1 ? 'is' : 'are'} not among the skills of ${role.role}: ${role.skills.join(', ')}`);
      skills = focusSkills.map((s) => allowed.get(s.toLowerCase()));
    }
    const c = constraints();
    const found = await usersStore.findCandidatesBySkills(includeRelated ? withRelated(skills) : skills,
      [...new Set([...ctx.state.baseExcludeIds, ...c.exclude])], {
        // The user's constraints are applied in the query and cannot be loosened by the agent.
        minExperience: c.minExperience ?? 1,
        alwaysInclude: Object.values(c.pins),
        limit,
        sharingSlotsWith: sharingSlotsWithRequester ? { userId: ctx.state.userId, weekendsOnly: c.weekendsOnly } : null,
      });
    const previous = ctx.state.pools[role.role] ?? { skills: role.skills, candidates: [], searches: [] };
    const known = new Set(previous.candidates.map((p) => p.id));
    const added = found.filter((p) => !known.has(p.id)).map(compact);
    const strategy = [
      focusSkills?.length ? `focus ${skills.join('+')}` : 'all skills',
      includeRelated ? 'related' : 'exact',
      sharingSlotsWithRequester ? 'shares a slot with you' : null,
    ].filter(Boolean).join(', ');
    ctx.state.pools = {
      ...ctx.state.pools,
      [role.role]: { skills: role.skills, candidates: [...previous.candidates, ...added].slice(0, LIMITS.poolCap), searches: [...previous.searches, strategy] },
    };
    ctx.state.strategiesTried = [...ctx.state.strategiesTried, `search:${role.role}:${strategy}`];

    const ranked = rankForRole(ctx.state.pools[role.role].candidates, role, plan().requirement.domain).slice(0, 6);
    return {
      label: `Searching for ${role.role}`,
      detail: `${found.length} found (${added.length} new), ${strategy}${c.minExperience ? `, level ${c.minExperience}+` : ''}`,
      summary: {
        role: role.role,
        found: found.length,
        new: added.length,
        poolSize: ctx.state.pools[role.role].candidates.length,
        top: ranked.map((m) => ({ id: m.candidate.id, name: safeName(m.candidate.name), fit: m.fit, level: m.candidate.experienceLevel, freeSlots: m.candidate.availability.length })),
      },
    };
  }, {
    name: 'search_candidates',
    description: 'Search the student database for candidates for one role. Results are added to that role\'s candidate pool. The user\'s constraints (experience level, people left out) are always applied.',
    schema: searchSchema,
  });

  const getCandidateDetails = tool(async ({ userIds }) => {
    const people = userIds.map((id) => {
      const p = candidateById(id);
      if (!p) throw new ToolError(`Candidate ${id} has not been found by a search yet`);
      return p;
    });
    const requesterSlots = new Set((ctx.state.requester.availability ?? []).map((s) => `${s.day}:${s.slot}`));
    return {
      label: `Looking at ${people.length} candidate${people.length === 1 ? '' : 's'} more closely`,
      detail: people.map((p) => p.name.split(' ')[0]).join(', '),
      summary: people.map((p) => ({
        id: p.id,
        name: safeName(p.name),
        level: p.experienceLevel,
        skills: p.skills.map((s) => s.name),
        interests: p.interests,
        freeSlots: p.availability.map(slotLabel),
        slotsSharedWithRequester: p.availability.filter((s) => requesterSlots.has(`${s.day}:${s.slot}`)).length,
      })),
    };
  }, {
    name: 'get_candidate_details',
    description: 'Get the skills, interests, experience and free time of up to 5 candidates already found.',
    schema: detailsSchema,
  });

  const matchTeam = tool(async ({ breadth }) => {
    const roles = plan().requirement.roles;
    const unsearched = roles.filter((r) => !ctx.state.pools[r.role]).map((r) => r.role);
    if (unsearched.length === roles.length) throw new ToolError('No candidates have been searched yet. Call search_candidates first.');
    // Keep the combination search bounded: at most ~60,000 teams.
    let topK = breadth;
    while (topK > 3 && (topK + 1) ** roles.length > 60_000) topK -= 1;
    const ranked = roles.map((r) => ({ role: r.role, skills: r.skills, ranked: rankForRole(ctx.state.pools[r.role]?.candidates ?? [], r, plan().requirement.domain) }));
    const c = constraints();
    const out = optimiseTeam(ranked, ctx.state.requester, { weekendsOnly: c.weekendsOnly, pins: c.pins, topK });
    // A pinned person who no longer qualifies is released, and the log says so.
    if (out.droppedPins.length) {
      const pins = { ...c.pins };
      for (const role of out.droppedPins) delete pins[role];
      ctx.state.plan = { ...ctx.state.plan, constraints: { ...c, pins } };
    }
    ctx.state.team = {
      roles: out.roles.map((r) => ({ role: r.role, skills: r.skills, pick: toMatch(r.pick), alternates: r.alternates.map(toMatch) })),
      team: out.team,
      considered: out.considered,
      breadth: topK,
      droppedPins: out.droppedPins,
    };
    ctx.state.teamVersion += 1;
    ctx.state.availabilityChecked = false;
    ctx.state.kickoff = null;
    ctx.state.strategiesTried = [...ctx.state.strategiesTried, `match:${topK}`];
    const filled = out.roles.filter((r) => r.pick).length;
    return {
      label: 'Comparing possible teams',
      detail: `Scored ${out.considered.toLocaleString('en')} combinations (top ${topK} per role); the best fills ${filled} of ${out.roles.length} roles and scores ${percent(out.team.score)}${out.droppedPins.length ? `; released your fixed choice for ${out.droppedPins.join(', ')}` : ''}${unsearched.length ? `; not yet searched: ${unsearched.join(', ')}` : ''}`,
      summary: {
        score: out.team.score,
        parts: out.team.parts,
        considered: out.considered,
        picks: out.roles.map((r) => ({ role: r.role, pick: r.pick ? { id: r.pick.candidate.id, name: safeName(r.pick.candidate.name), fit: r.pick.fit } : null, alternates: r.alternates.length })),
        sharedSlots: out.team.commonSlots.length,
        missingSkills: out.team.coverage.filter((x) => x.credit === 0).map((x) => x.skill),
        notYetSearched: unsearched,
      },
    };
  }, {
    name: 'match_team',
    description: 'Build the best whole team from the current candidate pools: every combination of the strongest candidates is scored on individual fit, a shared schedule and skill coverage. Replaces the current team.',
    schema: matchSchema,
  });

  const checkAvailability = tool(async () => {
    const team = ctx.state.team;
    if (!team) throw new ToolError('There is no team yet. Call match_team first.');
    const picks = team.roles.filter((r) => r.pick).map((r) => candidateById(r.pick.user.id)).filter(Boolean);
    const calendars = [ctx.state.requester.availability, ...picks.map((p) => p.availability)];
    const kickoff = chooseKickoff(calendars, team.team.commonSlots, { weekendsOnly: constraints().weekendsOnly });
    ctx.state.kickoff = kickoff;
    ctx.state.availabilityChecked = true;
    const unposted = picks.filter((p) => !p.availability.length).map((p) => safeName(p.name));
    return {
      label: 'Checking availability',
      detail: !kickoff ? 'Nobody has shared availability'
        : kickoff.forAll ? `Everyone is free on ${slotLabel(kickoff)} (${team.team.commonSlots.length} shared slot${team.team.commonSlots.length === 1 ? '' : 's'})`
          : `No slot is confirmed for everyone; ${slotLabel(kickoff)} works for ${kickoff.available} of ${kickoff.total}`,
      summary: { kickoff: kickoff ? { when: slotLabel(kickoff), forAll: kickoff.forAll, available: kickoff.available, total: kickoff.total } : null, sharedSlots: team.team.commonSlots.length, notShared: unposted },
    };
  }, {
    name: 'check_availability',
    description: 'Check when the current team can meet and choose a kickoff slot.',
    schema: emptySchema,
  });

  const finish = tool(async ({ rationale }) => ({ label: 'Ready to propose', detail: rationale, summary: { finished: true } }), {
    name: 'finish',
    description: 'Stop and write the proposal. Call this when the evaluation says the team meets the requirements, or when no further search can improve it.',
    schema: finishSchema,
  });

  return { search_candidates: searchCandidates, get_candidate_details: getCandidateDetails, match_team: matchTeam, check_availability: checkAvailability, finish };
}

export { ToolError };

/** Tool definitions in the Messages API format, generated from the same zod schemas the tools validate with. */
export function toolDefinitions(tools) {
  return Object.values(tools).map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: z.toJSONSchema(t.schema, { io: 'input' }),
  }));
}
