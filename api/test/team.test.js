import test from 'node:test';
import assert from 'node:assert/strict';
import { individualFit, rankForRole, commonSlots, teamScore, optimiseTeam, chooseKickoff, FIT_WEIGHTS, TEAM_WEIGHTS } from '../src/features/agent/team.js';
import { skillCredit, relatedTo, withRelated } from '../src/features/agent/skillGraph.js';

const person = (id, over = {}) => ({
  id,
  name: over.name ?? id,
  skills: (over.skills ?? ['React']).map((name) => ({ name })),
  availability: over.availability ?? [],
  interests: over.interests ?? [],
  experienceLevel: over.experienceLevel ?? 1,
});
const slot = (day, s = 0) => ({ day, slot: s });
const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);

test('both sets of weights add up to 1', () => {
  assert.ok(Math.abs(sum(FIT_WEIGHTS) - 1) < 1e-9);
  assert.ok(Math.abs(sum(TEAM_WEIGHTS) - 1) < 1e-9);
});

test('related skills are symmetric and earn half credit', () => {
  assert.ok(relatedTo('React').includes('Next.js'));
  assert.ok(relatedTo('next.js').includes('React'));
  assert.deepEqual(skillCredit(new Map([['react', 'React']]), 'React'), { credit: 1, via: null });
  assert.deepEqual(skillCredit(new Map([['next.js', 'Next.js']]), 'React'), { credit: 0.5, via: 'Next.js' });
  assert.deepEqual(skillCredit(new Map([['figma', 'Figma']]), 'React'), { credit: 0, via: null });
  assert.ok(withRelated(['React']).includes('React') && withRelated(['React']).includes('Next.js'));
});

test('individual fit follows the documented formula and explains related credit', () => {
  const direct = individualFit(person('a', { skills: ['React'], interests: ['fintech'], experienceLevel: 5 }), { skills: ['React'], domain: 'fintech' });
  assert.equal(direct.fit, 1);
  const related = individualFit(person('b', { skills: ['Next.js'], interests: [], experienceLevel: 3 }), { skills: ['React'], domain: 'fintech' });
  // 0.6 * 0.5 + 0.25 * 0 + 0.15 * 0.5
  assert.equal(related.fit, 0.38);
  assert.deepEqual(related.matched, [{ skill: 'React', credit: 0.5, via: 'Next.js' }]);
  assert.ok(related.reasons.some((r) => r.includes('Next.js') && r.includes('related to React')));
});

test('ranking drops people with no matching or related skill and breaks ties by name', () => {
  const ranked = rankForRole([person('z', { name: 'Zed' }), person('a', { name: 'Amy' }), person('x', { name: 'Xi', skills: ['Figma'] })], { skills: ['React'] }, 'general');
  assert.deepEqual(ranked.map((r) => r.candidate.name), ['Amy', 'Zed']);
});

test('common slots are the slots every person shares; weekend filter applies', () => {
  const a = [slot(0), slot(5), slot(6)];
  const b = [slot(5), slot(6), slot(2)];
  assert.deepEqual(commonSlots([a, b]), [slot(5), slot(6)]);
  assert.deepEqual(commonSlots([a, b, [slot(6)]]), [slot(6)]);
  assert.deepEqual(commonSlots([[slot(0)], [slot(0)]], { weekendsOnly: true }), []);
  // commonSlots only compares people who posted; the score and kickoff account for the unknowns.
  assert.deepEqual(commonSlots([a, []]), a);
});

test('the optimiser prefers a team that can meet over the strongest individuals', () => {
  const requester = person('me', { availability: [slot(5), slot(5, 1), slot(6)] });
  // Star is the best individual for Frontend but shares no slot; Solid is slightly weaker and shares all three.
  const star = person('star', { name: 'Star', skills: ['React'], experienceLevel: 5, availability: [slot(1)] });
  const solid = person('solid', { name: 'Solid', skills: ['React'], experienceLevel: 4, availability: [slot(5), slot(5, 1), slot(6)] });
  const back = person('back', { name: 'Back', skills: ['Node.js'], experienceLevel: 3, availability: [slot(5), slot(5, 1), slot(6)] });
  const roles = [{ role: 'Frontend', skills: ['React'] }, { role: 'Backend', skills: ['Node.js'] }];
  const ranked = roles.map((r) => ({ ...r, ranked: rankForRole([star, solid, back], r, 'general') }));
  assert.equal(ranked[0].ranked[0].candidate.id, 'star', 'individually, Star ranks first');

  const out = optimiseTeam(ranked, requester);
  assert.equal(out.roles[0].pick.candidate.id, 'solid');
  assert.equal(out.roles[1].pick.candidate.id, 'back');
  assert.equal(out.team.commonSlots.length, 3);
  assert.equal(out.team.parts.schedule, 1);
  assert.ok(out.roles[0].alternates.some((a) => a.candidate.id === 'star'), 'Star stays available as an alternate');
  assert.ok(out.considered > 1);
});

test('no one is picked for two roles, and a pin fixes a person in place', () => {
  const requester = person('me');
  const both = person('both', { name: 'Both', skills: ['React', 'Node.js'], experienceLevel: 5 });
  const other = person('other', { name: 'Other', skills: ['Node.js', 'React'], experienceLevel: 2 });
  const roles = [{ role: 'Frontend', skills: ['React'] }, { role: 'Backend', skills: ['Node.js'] }];
  const ranked = roles.map((r) => ({ ...r, ranked: rankForRole([both, other], r, 'general') }));
  const free = optimiseTeam(ranked, requester);
  const ids = free.roles.map((r) => r.pick.candidate.id);
  assert.equal(new Set(ids).size, 2);
  const pinned = optimiseTeam(ranked, requester, { pins: { Backend: 'both' } });
  assert.equal(pinned.roles[1].pick.candidate.id, 'both');
  assert.equal(pinned.roles[0].pick.candidate.id, 'other');
});

test('a role nobody can fill is left open rather than blocking the team', () => {
  const ranked = [
    { role: 'Frontend', skills: ['React'], ranked: rankForRole([person('a')], { skills: ['React'] }, 'general') },
    { role: 'ML', skills: ['Python'], ranked: [] },
  ];
  const out = optimiseTeam(ranked, person('me'));
  assert.equal(out.roles[0].pick.candidate.id, 'a');
  assert.equal(out.roles[1].pick, null);
});

test('team coverage counts a skill as covered if anyone on the team has it', () => {
  const roles = [{ role: 'Frontend', skills: ['React', 'TypeScript'] }, { role: 'Backend', skills: ['Node.js'] }];
  const front = { fit: 0.5, candidate: person('f', { skills: ['React'] }) };
  const back = { fit: 0.5, candidate: person('b', { name: 'Bea', skills: ['Node.js', 'TypeScript'] }) };
  const out = teamScore([front, back], person('me'), roles);
  assert.equal(out.parts.coverage, 1);
  assert.equal(out.coverage.find((c) => c.skill === 'TypeScript').by, 'Bea');
});

test('kickoff is the earliest shared slot, or the slot where most people are free', () => {
  const a = [slot(5, 1), slot(6)];
  const b = [slot(5, 1), slot(2)];
  assert.deepEqual(chooseKickoff([a, b], commonSlots([a, b])), { day: 5, slot: 1, available: 2, total: 2, forAll: true });
  const c = [slot(2)];
  // No slot suits all three. The requester (first calendar) is free on (5,1) and (6,0); (5,1) also suits b.
  const partial = chooseKickoff([a, b, c], commonSlots([a, b, c]));
  assert.deepEqual(partial, { day: 5, slot: 1, available: 2, total: 3, forAll: false });
  assert.equal(chooseKickoff([[], []], []), null);
});

test('someone with no calendar is unknown, not free', () => {
  const requester = person('me', { availability: [slot(5), slot(5, 1), slot(6)] });
  const known = person('k', { name: 'Known', skills: ['React'], experienceLevel: 3, availability: [slot(5), slot(5, 1), slot(6)] });
  const unknown = person('u', { name: 'Unknown', skills: ['React'], experienceLevel: 3, availability: [] });
  const roles = [{ role: 'Frontend', skills: ['React'] }];
  const score = (c) => teamScore([{ fit: 0.5, candidate: c }], requester, roles);
  assert.equal(score(known).parts.schedule, 1);
  assert.equal(score(unknown).parts.schedule, 0.5, 'half the team has no calendar, so half the schedule score');
  // The kickoff is only "for all" when everyone has posted and is free.
  const cals = [requester.availability, []];
  const kickoff = chooseKickoff(cals, commonSlots(cals));
  assert.equal(kickoff.forAll, false);
  assert.deepEqual([kickoff.available, kickoff.total], [1, 2]);
});

test('a role is never left open while someone qualifies, and a stale pin is released', () => {
  const requester = person('me', { availability: [slot(5), slot(5, 1), slot(6)] });
  const front = person('f', { name: 'Fay', skills: ['React'], availability: [slot(5), slot(5, 1), slot(6)] });
  // Bob shares no slot, so adding him costs the whole schedule score. He is still picked.
  const back = person('b', { name: 'Bob', skills: ['Node.js'], availability: [slot(1)] });
  const roles = [{ role: 'Frontend', skills: ['React'] }, { role: 'Backend', skills: ['Node.js'] }];
  const ranked = roles.map((r) => ({ ...r, ranked: rankForRole([front, back], r, 'general') }));
  const out = optimiseTeam(ranked, requester);
  assert.equal(out.roles[1].pick.candidate.id, 'b');
  const stale = optimiseTeam(ranked, requester, { pins: { Backend: 'someone-gone' } });
  assert.deepEqual(stale.droppedPins, ['Backend']);
  assert.equal(stale.roles[1].pick.candidate.id, 'b');
});
