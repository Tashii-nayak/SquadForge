import test from 'node:test';
import assert from 'node:assert/strict';
import { planFromGoal, planRefinement, rolesFromText, constraintsFromText, asksForMore, mergeConstraints, EMPTY_CONSTRAINTS } from '../src/features/agent/planner.js';
import { setLlmOverride } from '../src/features/agent/llm/index.js';

const catalogue = [
  { name: 'React', category: 'Frontend' }, { name: 'TypeScript', category: 'Frontend' }, { name: 'HTML/CSS', category: 'Frontend' },
  { name: 'JavaScript', category: 'Frontend' }, { name: 'Java', category: 'Backend' }, { name: 'Node.js', category: 'Backend' },
  { name: 'PostgreSQL', category: 'Backend' }, { name: 'REST APIs', category: 'Backend' },
  { name: 'Pitching', category: 'Business' }, { name: 'Public Speaking', category: 'Business' }, { name: 'Market Research', category: 'Business' },
  { name: 'Figma', category: 'Design' }, { name: 'UI/UX Design', category: 'Design' }, { name: 'Prototyping', category: 'Design' },
];
const people = [{ id: 'u-aman', name: 'Aman Khan' }, { id: 'u-sanya', name: 'Sanya Rao' }];
const previous = {
  requirement: { domain: 'fintech', roles: [{ role: 'Frontend developer', skills: ['React'] }] },
  constraints: { ...EMPTY_CONSTRAINTS },
};

test('the demo sentence becomes three roles in fintech', async () => {
  setLlmOverride(null);
  const plan = await planFromGoal({ goal: 'Build my team for a fintech hack (need React + backend + pitch)', catalogue });
  assert.equal(plan.mode, 'rules');
  assert.equal(plan.scope, 'team');
  assert.equal(plan.requirement.domain, 'fintech');
  assert.deepEqual(plan.requirement.roles.map((r) => r.role), ['Frontend developer', 'Backend developer', 'Pitch & business lead']);
  assert.deepEqual(plan.requirement.roles[0].skills, ['React'], 'a named skill is matched on exactly');
});

test('skills match as whole words: JavaScript does not imply Java', () => {
  assert.deepEqual(rolesFromText('Looking for someone good at JavaScript', catalogue), [{ role: 'Frontend developer', skills: ['JavaScript'] }]);
});

test('constraints named in the first request are picked up', async () => {
  const plan = await planFromGoal({ goal: 'Need a senior designer, weekends only', catalogue });
  assert.equal(plan.constraints.minExperience, 4);
  assert.equal(plan.constraints.weekendsOnly, true);
});

test('a vague goal uses the project\'s open roles, then a starter team', async () => {
  const withProject = await planFromGoal({ goal: 'please find me people', catalogue, projectRoles: [{ role: 'Designer', skills: ['Figma'] }] });
  assert.deepEqual(withProject.requirement.roles, [{ role: 'Designer', skills: ['Figma'] }]);
  const bare = await planFromGoal({ goal: 'please find me people', catalogue });
  assert.equal(bare.requirement.roles.length, 3);
});

test('constraint words: seniority, weekends, tone, and people by first name', () => {
  assert.deepEqual(constraintsFromText('more senior please'), { minExperience: 4 });
  assert.deepEqual(constraintsFromText('weekends only'), { weekendsOnly: true });
  assert.deepEqual(constraintsFromText('make it more formal'), { tone: 'formal' });
  assert.deepEqual(constraintsFromText('without Aman', people), { exclude: ['u-aman'] });
  assert.deepEqual(constraintsFromText('I like Aman', people), {}, 'a name alone removes nobody');
  assert.deepEqual(constraintsFromText('what a nice day'), {});
});

test('merging keeps values in range and unpins an excluded person', () => {
  const pinned = { ...EMPTY_CONSTRAINTS, pins: { Frontend: 'u-aman' } };
  const next = mergeConstraints(pinned, { minExperience: 99, exclude: ['u-aman'], tone: 'shouty' });
  assert.equal(next.minExperience, 5);
  assert.deepEqual(next.pins, {});
  assert.equal(next.tone, 'friendly');
  assert.deepEqual(pinned.pins, { Frontend: 'u-aman' }, 'the input is not mutated');
});

test('refinement: a tone change only rewrites messages; a people change rebuilds the team', async () => {
  setLlmOverride(null);
  const tone = await planRefinement({ instruction: 'shorter messages', previous, people, catalogue });
  assert.equal(tone.scope, 'messages');
  assert.equal(tone.constraints.tone, 'short');
  const senior = await planRefinement({ instruction: 'more senior and without Sanya', previous, people, catalogue });
  assert.equal(senior.scope, 'team');
  assert.equal(senior.constraints.minExperience, 4);
  assert.deepEqual(senior.constraints.exclude, ['u-sanya']);
});

test('refinement: "also add a designer" appends a role', async () => {
  const plan = await planRefinement({ instruction: 'also add a designer', previous, people, catalogue });
  assert.deepEqual(plan.requirement.roles.map((r) => r.role), ['Frontend developer', 'Designer']);
  assert.equal(plan.scope, 'team');
});

test('refinement: an instruction with no recognisable change is reported, not guessed', async () => {
  const plan = await planRefinement({ instruction: 'hmm interesting', previous, people, catalogue });
  assert.equal(plan.understood, false);
});

test('model output is forced into the catalogue and its scope claim is checked', async (t) => {
  t.after(() => setLlmOverride(null));
  setLlmOverride(async () => ({
    domain: 'not-a-domain',
    roles: [{ role: 'Frontend developer', skills: ['react', 'Mind Reading'] }, { role: 'Wizard', skills: ['Spellcasting'] }, { role: 'frontend developer', skills: ['React'] }],
    minExperience: 4, weekendsOnly: false, excludeRefs: ['p2', 'p9'], tone: 'formal',
    scope: 'messages', // wrong: seniority and people changed, so the team must be rebuilt
  }));
  const plan = await planRefinement({ instruction: 'anything', previous, people, catalogue });
  assert.equal(plan.mode, 'llm');
  assert.deepEqual(plan.requirement.roles, [{ role: 'Frontend developer', skills: ['React'] }]);
  assert.equal(plan.requirement.domain, 'fintech', 'an invalid domain keeps the previous one');
  assert.deepEqual(plan.constraints.exclude, ['u-sanya'], 'unknown refs are dropped');
  assert.equal(plan.scope, 'team');
});

test('if the model fails, rules answer instead', async (t) => {
  t.after(() => setLlmOverride(null));
  setLlmOverride(async () => null);
  const plan = await planFromGoal({ goal: 'need a designer for my edtech idea', catalogue });
  assert.equal(plan.mode, 'rules');
  assert.equal(plan.requirement.domain, 'edtech');
  assert.equal(plan.requirement.roles[0].role, 'Designer');
});

test('negations and partial words are read correctly', () => {
  const people2 = [...people, { id: 'u-priya', name: 'Priya Das' }];
  // People: only the name after the removal word goes.
  assert.deepEqual(constraintsFromText('replace Aman with Priya', people2), { exclude: ['u-aman'] });
  assert.deepEqual(constraintsFromText('use Priya instead of Aman', people2), { exclude: ['u-aman'] });
  assert.deepEqual(constraintsFromText('do not drop Aman', people2), {});
  assert.deepEqual(constraintsFromText('keep Aman, remove Sanya', people2), { exclude: ['u-sanya'] });
  assert.deepEqual(constraintsFromText('without Aman.', people2), { exclude: ['u-aman'] });
  assert.deepEqual(constraintsFromText('without Aman and Sanya', people2), { exclude: ['u-aman', 'u-sanya'] });
  // Weekends.
  assert.deepEqual(constraintsFromText('not on weekends'), { weekendsOnly: false });
  assert.deepEqual(constraintsFromText('no weekends please'), { weekendsOnly: false });
  assert.deepEqual(constraintsFromText('only on weekends'), { weekendsOnly: true });
  // Tone.
  assert.deepEqual(constraintsFromText('less formal'), { tone: 'friendly' });
  assert.deepEqual(constraintsFromText('informal please'), { tone: 'friendly' });
  // Seniority.
  assert.deepEqual(constraintsFromText('inexperienced people are fine'), {});
  assert.deepEqual(constraintsFromText('not senior'), { minExperience: null });
  assert.deepEqual(constraintsFromText('need React expertise'), {});
  // Roles.
  assert.equal(asksForMore("we don't need a designer"), false);
  assert.equal(asksForMore('no need for a backend dev'), false);
  assert.equal(asksForMore('also add a designer'), true);
  assert.deepEqual(rolesFromText('we run linux and present on sunday', catalogue), []);
});

test('a first goal is not mistaken for an instruction', async () => {
  setLlmOverride(null);
  const weekend = await planFromGoal({ goal: 'Team for a weekend fintech hackathon, need React and backend', catalogue });
  assert.equal(weekend.constraints.weekendsOnly, false);
  const short = await planFromGoal({ goal: 'Short on time, need a formal pitch person and a designer', catalogue });
  assert.equal(short.constraints.tone, 'friendly');
});

test('refinement that changes nothing is reported as such', async () => {
  const senior = { ...previous, constraints: { ...EMPTY_CONSTRAINTS, minExperience: 4 } };
  const plan = await planRefinement({ instruction: 'even more senior', previous: senior, people, catalogue });
  assert.equal(plan.understood, false);
  assert.equal(plan.detail, 'no_change');
});
