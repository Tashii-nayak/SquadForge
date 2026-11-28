// Team matching. Pure functions: no database, no LLM. This file is the complete answer to
// "why this team?".
//
// Two levels:
//   1. Individual fit: how well one person suits one role.
//   2. Team score: how good a whole set of picks is together. A team needs a time when everyone is
//      free and needs its skills covered between its members, which no per-person score can see.
// The optimiser compares every combination of the strongest candidates and keeps the best team.
import { skillCredit } from './skillGraph.js';

export const FIT_WEIGHTS = Object.freeze({ skill: 0.6, interest: 0.25, experience: 0.15 });
export const TEAM_WEIGHTS = Object.freeze({ fit: 0.5, schedule: 0.3, coverage: 0.2 });

/** Candidates per role that enter the combination search. With "leave open" that is 6 options for each of up to 5 roles: 7,776 teams at most. */
export const TOP_K = 5;
/** Shared free slots that count as a fully workable schedule. */
export const SLOTS_FOR_FULL_SCHEDULE = 3;

const round2 = (n) => Math.round(n * 100) / 100;
const round4 = (n) => Math.round(n * 10000) / 10000;
const key = (s) => `${s.day}:${s.slot}`;
const isWeekend = (s) => s.day >= 5;
const bySlot = (a, b) => a.day - b.day || a.slot - b.slot;

/** How well one person suits one role. */
export function individualFit(candidate, { skills, domain }) {
  const has = new Map(candidate.skills.map((s) => [s.name.toLowerCase(), s.name]));
  const matched = skills.map((skill) => ({ skill, ...skillCredit(has, skill) }));
  const skill = skills.length ? matched.reduce((sum, m) => sum + m.credit, 0) / skills.length : 0;
  const interest = domain === 'general' ? 0.5 : candidate.interests.includes(domain) ? 1 : 0;
  const experience = (candidate.experienceLevel - 1) / 4;
  const fit = FIT_WEIGHTS.skill * skill + FIT_WEIGHTS.interest * interest + FIT_WEIGHTS.experience * experience;

  const direct = matched.filter((m) => m.credit === 1).map((m) => m.skill);
  const related = matched.filter((m) => m.via);
  const reasons = [];
  if (direct.length) reasons.push(`Has ${direct.join(', ')}`);
  for (const m of related) reasons.push(`Has ${m.via}, which is related to ${m.skill} (half credit)`);
  if (!direct.length && !related.length) reasons.push('Has none of the listed skills');
  if (domain !== 'general') reasons.push(interest ? `Interested in ${domain}` : `Has not listed ${domain} as an interest`);
  reasons.push(`Experience level ${candidate.experienceLevel} of 5`);

  return {
    fit: round2(fit),
    parts: { skill: round4(skill), interest: round4(interest), experience: round4(experience) },
    matched: matched.filter((m) => m.credit > 0),
    reasons,
  };
}

/** Best individual fit first; ties broken by name, then id, so results are reproducible. */
export function rankForRole(candidates, role, domain) {
  return candidates
    .map((candidate) => ({ candidate, ...individualFit(candidate, { skills: role.skills, domain }) }))
    .filter((m) => m.matched.length > 0)
    .sort((a, b) => b.fit - a.fit || a.candidate.name.localeCompare(b.candidate.name) || String(a.candidate.id).localeCompare(String(b.candidate.id)));
}

/** Slots in which every one of the given people is free. */
export function commonSlots(availabilities, { weekendsOnly = false } = {}) {
  const people = availabilities.filter((a) => a.length);
  if (!people.length) return [];
  const sets = people.map((a) => new Set(a.map(key)));
  const seen = new Set();
  return people[0]
    .filter((s) => {
      if (seen.has(key(s))) return false;
      seen.add(key(s));
      return (!weekendsOnly || isWeekend(s)) && sets.every((set) => set.has(key(s)));
    })
    .sort(bySlot);
}

/**
 * Score a whole team.
 * @param picks one ranked match per role, or null where a role is left open
 * @param requester the person building the team (their availability counts too)
 */
export function teamScore(picks, requester, roles, { weekendsOnly = false } = {}) {
  const members = picks.filter(Boolean);
  const fit = picks.length ? picks.reduce((sum, p) => sum + (p ? p.fit : 0), 0) / picks.length : 0;

  const calendars = [requester.availability, ...members.map((m) => m.candidate.availability)];
  const shared = members.length ? commonSlots(calendars, { weekendsOnly }) : [];
  // Someone who has not posted availability is unknown, not free: the schedule score is scaled by
  // the share of the team whose calendar we actually know.
  const known = calendars.filter((c) => c.length).length / calendars.length;
  const schedule = Math.min(1, shared.length / SLOTS_FOR_FULL_SCHEDULE) * known;

  // Coverage looks at the team as a whole: a skill counts as covered if anyone on the team has it.
  const required = [...new Set(roles.flatMap((r) => r.skills))];
  const team = members.map((m) => ({ name: m.candidate.name, has: new Map(m.candidate.skills.map((s) => [s.name.toLowerCase(), s.name])) }));
  const coverage = required.map((skill) => {
    let best = { credit: 0, via: null, by: null };
    for (const person of team) {
      const c = skillCredit(person.has, skill);
      if (c.credit > best.credit) best = { ...c, by: person.name };
    }
    return { skill, ...best };
  });
  const covered = required.length ? coverage.reduce((sum, c) => sum + c.credit, 0) / required.length : 0;

  const score = TEAM_WEIGHTS.fit * fit + TEAM_WEIGHTS.schedule * schedule + TEAM_WEIGHTS.coverage * covered;
  return {
    score: round2(score),
    parts: { fit: round4(fit), schedule: round4(schedule), coverage: round4(covered) },
    commonSlots: shared,
    coverage,
  };
}

/**
 * Pick the best team. For each role the strongest TOP_K candidates (plus "leave open") are
 * considered; every combination without a repeated person is scored as a team.
 * @param rankedByRole [{ role, skills, ranked }] from rankForRole
 * @param pins { roleName: userId } people the user fixed in place
 * @param topK candidates per role to combine (the agent widens this when a first attempt falls short)
 * @returns { roles: [{ role, skills, pick, alternates }], team, considered, droppedPins }
 */
export function optimiseTeam(rankedByRole, requester, { weekendsOnly = false, pins = {}, topK = TOP_K } = {}) {
  const roles = rankedByRole.map((r) => ({ role: r.role, skills: r.skills }));
  // A pin only holds while that person is still a candidate for the role (they may have been
  // excluded or filtered out since). Dropped pins are reported back, never silently ignored.
  const droppedPins = [];
  const taken = new Set();
  const options = rankedByRole.map((r) => {
    const pinned = pins[r.role] && !taken.has(pins[r.role]) && r.ranked.find((m) => m.candidate.id === pins[r.role]);
    if (pins[r.role] && !pinned) droppedPins.push(r.role);
    if (pinned) taken.add(pinned.candidate.id);
    return pinned ? [pinned] : [...r.ranked.slice(0, topK), null];
  });

  let best = null;
  let considered = 0;
  const current = [];
  const used = new Set();

  // A role is only left open when nobody qualifies or the only candidates are already on the team:
  // more roles filled always wins. After that the team score decides, then total fit, then names.
  const better = (a, b) => {
    const filled = (x) => x.picks.filter(Boolean).length;
    if (filled(a) !== filled(b)) return filled(a) > filled(b);
    if (a.team.score !== b.team.score) return a.team.score > b.team.score;
    const sum = (x) => x.picks.reduce((s, p) => s + (p ? p.fit : 0), 0);
    if (sum(a) !== sum(b)) return sum(a) > sum(b);
    const names = (x) => x.picks.map((p) => (p ? p.candidate.name : '~')).join('|');
    return names(a) < names(b);
  };

  const walk = (index) => {
    if (index === options.length) {
      considered += 1;
      const candidate = { picks: [...current], team: teamScore(current, requester, roles, { weekendsOnly }) };
      if (!best || better(candidate, best)) best = candidate;
      return;
    }
    for (const option of options[index]) {
      if (option && used.has(option.candidate.id)) continue;
      if (option) used.add(option.candidate.id);
      current.push(option);
      walk(index + 1);
      current.pop();
      if (option) used.delete(option.candidate.id);
    }
  };
  walk(0);

  const picked = new Set(best.picks.filter(Boolean).map((p) => p.candidate.id));
  return {
    roles: rankedByRole.map((r, i) => ({
      role: r.role,
      skills: r.skills,
      pick: best.picks[i],
      alternates: r.ranked.filter((m) => !picked.has(m.candidate.id)).slice(0, 2),
    })),
    team: best.team,
    considered,
    droppedPins,
  };
}

/**
 * Choose the kickoff slot: the earliest one everybody shares, or failing that the best partial slot
 * (one the requester can attend if possible, then the one where most people are free).
 * @param calendars the requester's availability first, then each picked person's
 * @returns { day, slot, available, total, forAll } or null when nobody has posted availability.
 *          `forAll` is true only when every person has posted a calendar and is free in that slot.
 */
export function chooseKickoff(calendars, shared, { weekendsOnly = false } = {}) {
  const total = calendars.length;
  const posted = calendars.filter((a) => a.length).length;
  if (!posted) return null;
  if (shared.length) return { ...shared[0], available: posted, total, forAll: posted === total };
  const requesterSlots = new Set((calendars[0] ?? []).map(key));
  const counts = new Map();
  for (const person of calendars) {
    for (const s of person) if (!weekendsOnly || isWeekend(s)) counts.set(key(s), { slot: s, n: (counts.get(key(s))?.n ?? 0) + 1 });
  }
  const mine = (c) => (requesterSlots.has(key(c.slot)) ? 1 : 0);
  const bestPartial = [...counts.values()].sort((a, b) => mine(b) - mine(a) || b.n - a.n || bySlot(a.slot, b.slot))[0];
  if (!bestPartial) return null;
  return { day: bestPartial.slot.day, slot: bestPartial.slot.slot, available: bestPartial.n, total, forAll: false };
}

/** How many of the given people are free in each slot (for the availability grid). */
export function slotCounts(calendars) {
  const counts = {};
  for (const person of calendars) for (const s of person) counts[key(s)] = (counts[key(s)] ?? 0) + 1;
  return counts;
}
