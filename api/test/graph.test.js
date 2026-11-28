// The LangGraph workflow: model-chosen tools, the refinement limit, checkpointed resume,
// concurrency and failure handling. The model is replaced by scripted answers (no network).
import test, { before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApi } from './helpers.js';
import { db } from '../src/db/index.js';
import { setDecisionOverride, setLlmOverride } from '../src/features/agent/llm/index.js';
import { checkpointer, runner } from '../src/features/agent/graph/runner.js';
import { PostgresCheckpointSaver } from '../src/features/agent/graph/checkpointer.js';

let api;
let demo;
const GOAL = 'Build my team for a fintech hack (need React + backend + pitch)';
const run = (goal = GOAL) => api.call('POST', '/agent/run', { token: demo.token, body: { goal } });
const picksOf = (p) => p.result.roles.filter((r) => r.pick).map((r) => ({ role: r.role, userId: r.pick.user.id, message: r.pick.draft }));

/** A scripted model: each call to decide() returns the next answer (or runs a function of the prompt). */
function script(...answers) {
  const seen = [];
  setDecisionOverride(async ({ prompt, tools }) => {
    const state = JSON.parse(prompt);
    seen.push({ state, tools: tools.map((t) => t.name) });
    const next = answers.length > 1 ? answers.shift() : answers[0];
    return typeof next === 'function' ? next(state) : next;
  });
  return seen;
}

before(async () => {
  api = await startTestApi();
  demo = await api.login();
});
after(() => api.stop());
afterEach(() => {
  setDecisionOverride(null);
  setLlmOverride(null);
  runner.setTimeBudget(60_000);
});

test('the model chooses the tools, in its own order, and the run follows', async () => {
  const seen = script(
    { calls: [{ name: 'search_candidates', input: { role: 'Pitch & business lead' } }], text: 'Start with the rarest role' },
    { calls: [{ name: 'search_candidates', input: { role: 'Frontend developer' } }, { name: 'search_candidates', input: { role: 'Backend developer', limit: 20 } }], text: 'Now the developers' },
    { calls: [{ name: 'match_team', input: { breadth: 4 } }, { name: 'check_availability', input: {} }], text: 'Build and check' },
    { calls: [{ name: 'finish', input: { rationale: 'Every role is filled and everyone can meet' } }], text: '' },
  );
  const res = await run();
  assert.equal(res.status, 201);
  const steps = res.body.steps;
  const decisions = steps.filter((s) => s.tool === 'agent');
  assert.ok(decisions.every((s) => s.mode === 'llm'));
  assert.equal(decisions.length, 4);
  // The model's order: pitch first, then the two developer searches.
  const searches = steps.filter((s) => s.tool === 'search_candidates').map((s) => s.label);
  assert.deepEqual(searches, ['Searching for Pitch & business lead', 'Searching for Frontend developer', 'Searching for Backend developer']);
  assert.match(steps.find((s) => s.tool === 'match_team').detail, /top 4 per role/);
  assert.equal(res.body.result.agent.decidedBy, 'llm');
  assert.equal(res.body.result.agent.stopReason, 'Every role is filled and everyone can meet');
  // The model saw the evaluation before finishing, and it was never offered a tool that acts.
  assert.equal(seen.at(-1).state.evaluation.satisfied, true);
  assert.deepEqual(seen[0].tools.sort(), ['check_availability', 'finish', 'get_candidate_details', 'match_team', 'search_candidates']);
  assert.equal(seen[0].state.goal, GOAL);
});

test('an unusable model answer falls back to rules for that step, never runs', async () => {
  let turn = 0;
  script(() => {
    turn += 1;
    if (turn === 1) return { calls: [{ name: 'send_invites', input: {} }], text: 'skip ahead' }; // unknown tool
    if (turn === 2) return { calls: [{ name: 'match_team', input: { breadth: 99 } }], text: '' }; // invalid input
    if (turn === 3) return null; // the call failed
    return { calls: [{ name: 'finish', input: { rationale: 'done' } }], text: '' };
  });
  const res = await run();
  assert.equal(res.status, 201);
  const modes = res.body.steps.filter((s) => s.tool === 'agent').map((s) => s.mode);
  assert.deepEqual(modes.slice(0, 3), ['rules', 'rules', 'rules']);
  assert.equal(res.body.result.agent.decidedBy, 'mixed');
  assert.ok(!res.body.steps.some((s) => s.tool === 'send_invites'));
  assert.equal((await db.query('SELECT count(*)::int AS n FROM messages')).rows[0].n, 0);
});

test('the model cannot finish before searching, or widen what was asked for', async () => {
  let turn = 0;
  script(() => {
    turn += 1;
    if (turn === 1) return { calls: [{ name: 'finish', input: { rationale: 'Nobody will fit' } }], text: '' };
    if (turn === 2) return { calls: [{ name: 'search_candidates', input: { role: 'Frontend developer', focusSkills: ['Kotlin'] } }], text: 'try Kotlin' };
    if (turn === 3) return { calls: [{ name: 'get_candidate_details', input: { userIds: ['00000000-0000-4000-8000-000000000000'] } }], text: '' };
    return { calls: [{ name: 'finish', input: { rationale: 'done' } }], text: '' };
  });
  const res = await run();
  assert.equal(res.status, 201);
  const steps = res.body.steps;
  assert.match(steps.find((s) => s.tool === 'agent').detail, /finish refused: nothing has been searched yet/);
  const kotlin = steps.find((s) => s.tool === 'search_candidates' && /Kotlin/.test(s.detail));
  assert.ok(kotlin && /not among the skills of Frontend developer/.test(kotlin.detail), 'a skill outside the role is refused');
  assert.match(steps.find((s) => s.tool === 'get_candidate_details').detail, /has not been found by a search yet/);
  // Nothing was invented: every pick came from a search.
  for (const role of res.body.result.roles) if (role.pick) assert.ok(role.pick.matched.length > 0);
});

test('refinement stops after two extra rounds, reports what is missing, and never relaxes a constraint', async () => {
  // Make DevOps impossible: nobody has any DevOps skill.
  await db.query("DELETE FROM user_skills WHERE skill_id IN (SELECT id FROM skills WHERE name IN ('Docker', 'AWS', 'CI/CD'))");
  // A model that never gives up: it keeps rebuilding the team.
  script(() => ({ calls: [{ name: 'search_candidates', input: { role: 'DevOps engineer', limit: 100 } }, { name: 'match_team', input: { breadth: 6 } }], text: 'Try again' }));
  const res = await run('Need a senior devops engineer and a react frontend developer for a fintech app');
  assert.equal(res.status, 201);
  const { result, steps } = res.body;
  assert.equal(steps.filter((s) => s.tool === 'evaluate' && /issue/.test(s.detail)).length >= 3, true);
  assert.equal(result.agent.refinementRounds, 2);
  assert.match(steps.find((s) => s.tool === 'agent' && s.mode === 'code').detail, /Stopped after 2 refinement rounds/);
  const devops = result.roles.find((r) => r.role === 'DevOps engineer');
  assert.equal(devops.pick, null, 'no DevOps engineer is invented');
  assert.ok(result.limitations.some((l) => /DevOps/.test(l)));
  assert.equal(result.evaluation.satisfied, false);
  // "Senior" was asked for, and every pick still respects it.
  assert.equal(result.constraints.minExperience, 4);
  for (const role of result.roles) if (role.pick) assert.ok(role.pick.user.experienceLevel >= 4);
});

test('the rule-based agent recognises a dead end instead of retrying it', async () => {
  const res = await run('Need a devops engineer and a designer for an edtech app');
  const { result, steps } = res.body;
  assert.equal(result.roles.find((r) => r.role === 'DevOps engineer').pick, null);
  // A broad search already found nobody for DevOps, so retrying narrower searches is pointless:
  // the agent recognises the dead end and stops with the reason, instead of burning its rounds.
  assert.equal(result.agent.refinementRounds, 0);
  assert.match(result.agent.stopReason, /No remaining strategy/);
  assert.ok(!steps.some((s) => s.tool === 'search_candidates' && /focus/.test(s.detail)));
  assert.ok(result.limitations.some((l) => /DevOps/.test(l)));
});

test('a paused workflow lives in Postgres and resumes from there', async () => {
  const first = (await run()).body;
  const threadId = first.threadId;
  // Nothing of the thread is kept in memory between requests...
  assert.equal(checkpointer.storage[threadId], undefined);
  // ...it is in the database, paused at the approval step.
  const rows = (await db.query('SELECT count(*)::int AS n FROM graph_checkpoints WHERE thread_id = $1', [threadId])).rows[0].n;
  assert.ok(rows > 3);
  const fresh = new PostgresCheckpointSaver();
  const tuple = await fresh.getTuple({ configurable: { thread_id: threadId } });
  assert.ok(tuple.pendingWrites.some(([, channel]) => channel === '__interrupt__'), 'a new saver sees the pending approval');
  const thread = (await db.query('SELECT status, current_proposal_id, waiting_checkpoint_id FROM agent_threads WHERE id = $1', [threadId])).rows[0];
  assert.deepEqual([thread.status, thread.current_proposal_id], ['waiting', first.id]);
  assert.equal(thread.waiting_checkpoint_id, tuple.config.configurable.checkpoint_id);

  // Resuming works purely from what was stored, and a finished thread's checkpoints are removed.
  const approved = await api.call('POST', `/agent/proposals/${first.id}/approve`, { token: demo.token, body: { picks: picksOf(first) } });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.invitesSent, picksOf(first).length);
  assert.equal((await db.query('SELECT status FROM agent_threads WHERE id = $1', [threadId])).rows[0].status, 'done');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM graph_checkpoints WHERE thread_id = $1', [threadId])).rows[0].n, 0);
});

test('two changes at the same moment: one runs, the other is told to wait', async () => {
  const first = (await run()).body;
  const path = `/agent/proposals/${first.id}/refine`;
  const [a, b] = await Promise.all([
    api.call('POST', path, { token: demo.token, body: { instruction: 'more senior' } }),
    api.call('POST', path, { token: demo.token, body: { instruction: 'weekends only' } }),
  ]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  const winner = a.status === 201 ? a.body : b.body;
  assert.equal(winner.version, 2);
});

test('a run that fails halfway leaves the proposal waiting, and the next change still works', async () => {
  const first = (await run()).body;
  // The writing step will crash on the next resume.
  setLlmOverride(async () => {
    throw new Error('provider exploded');
  });
  const broken = await api.call('POST', `/agent/proposals/${first.id}/refine`, { token: demo.token, body: { instruction: 'more formal' } });
  assert.equal(broken.status, 503);
  assert.equal((await api.call('GET', `/agent/proposals/${first.id}`, { token: demo.token })).body.status, 'pending');
  setLlmOverride(null);
  const ok = await api.call('POST', `/agent/proposals/${first.id}/refine`, { token: demo.token, body: { instruction: 'more formal' } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.version, 2);
  assert.match(ok.body.result.roles[0].pick.draft, /^Hello /);
});

test('an invalid approval keeps the workflow paused on the same proposal', async () => {
  const first = (await run()).body;
  const role = first.result.roles[0];
  const bad = await api.call('POST', `/agent/proposals/${first.id}/approve`, {
    token: demo.token, body: { picks: [{ role: role.role, userId: role.alternates[0].user.id, message: 'hi there' }] },
  });
  assert.equal(bad.status, 400);
  const thread = (await db.query('SELECT status, current_proposal_id FROM agent_threads WHERE id = $1', [first.threadId])).rows[0];
  assert.deepEqual([thread.status, thread.current_proposal_id], ['waiting', first.id]);
  const good = await api.call('POST', `/agent/proposals/${first.id}/approve`, { token: demo.token, body: { picks: picksOf(first) } });
  assert.equal(good.status, 200);
});

test('progress is streamed as the workflow runs, to the requester only', async () => {
  const before = (await db.query("SELECT count(*)::int AS n FROM events WHERE type = 'agent.step'")).rows[0].n;
  const res = await run();
  const events = (await db.query("SELECT recipients, payload FROM events WHERE type = 'agent.step' ORDER BY id")).rows.slice(before);
  assert.equal(events.length, res.body.steps.length);
  assert.ok(events.every((e) => e.recipients.length === 1 && e.recipients[0] === demo.user.id));
  assert.ok(events.every((e) => e.payload.threadId === res.body.threadId));
  // Progress events never alert anyone.
  assert.equal((await db.query("SELECT count(*)::int AS n FROM notifications WHERE type = 'agent.step'")).rows[0].n, 0);
});

test('the time budget stops the agent, and the team is still built from what was found', async () => {
  runner.setTimeBudget(400);
  // A slow model that only ever searches: it would never build a team on its own.
  script(async () => {
    await new Promise((resolve) => setTimeout(resolve, 250));
    return { calls: [{ name: 'search_candidates', input: { role: 'Frontend developer' } }], text: 'keep looking' };
  });
  const res = await run();
  assert.equal(res.status, 201);
  const { result, steps } = res.body;
  assert.match(result.agent.stopReason, /time budget/);
  assert.ok(!steps.some((s) => s.tool === 'match_team'), 'the agent itself never matched');
  assert.ok(result.roles.find((r) => r.role === 'Frontend developer').pick, 'the team was built in code from the candidates found');
  assert.ok(result.evaluation, 'and evaluated');
  setDecisionOverride(null);
  const approved = await api.call('POST', `/agent/proposals/${res.body.id}/approve`, { token: demo.token, body: { picks: picksOf(res.body) } });
  assert.equal(approved.status, 200);
});

test('a pending proposal whose workflow is gone can still be approved or rejected, not changed', async () => {
  const one = (await run()).body;
  const two = (await run()).body;
  // Simulate a workflow that crashed for good.
  await db.query("UPDATE agent_threads SET status = 'failed' WHERE id = ANY($1::uuid[])", [[one.threadId, two.threadId]]);
  const refine = await api.call('POST', `/agent/proposals/${one.id}/refine`, { token: demo.token, body: { instruction: 'more senior' } });
  assert.equal(refine.status, 409);
  assert.match(refine.body.error.message, /approve or reject it/);
  assert.equal((await api.call('POST', `/agent/proposals/${one.id}/approve`, { token: demo.token, body: { picks: picksOf(one) } })).status, 200);
  assert.equal((await api.call('POST', `/agent/proposals/${two.id}/reject`, { token: demo.token })).status, 200);
  assert.equal((await api.call('GET', `/agent/proposals/${two.id}`, { token: demo.token })).body.status, 'rejected');
});

test('people\'s names never reach the model, even inside evaluation results', async () => {
  const seen = script(
    { calls: [{ name: 'search_candidates', input: { role: 'Frontend developer' } }, { name: 'search_candidates', input: { role: 'Backend developer' } }, { name: 'search_candidates', input: { role: 'Pitch & business lead' } }], text: '' },
    { calls: [{ name: 'match_team', input: {} }, { name: 'check_availability', input: {} }], text: '' },
    { calls: [{ name: 'finish', input: { rationale: 'done' } }], text: '' },
  );
  const res = await run();
  const fullNames = res.body.result.roles.flatMap((r) => [r.pick, ...r.alternates]).filter(Boolean).map((m) => m.user.name);
  const prompts = seen.map((x) => JSON.stringify(x.state)).join(' ');
  for (const name of fullNames) assert.ok(!prompts.includes(name), `${name} was sent to the model`);
  assert.ok(seen.at(-1).state.evaluation.issues.every((i) => !('message' in i)));
});

test('if the backstop abort fires while the proposal is being saved, the proposal can still be decided', async () => {
  // Writing the messages takes 600 ms; the run is aborted at 300 ms, in the middle of it.
  runner.setTimeBudget(60_000, 300);
  setLlmOverride(async (request) => {
    if (request.name !== 'write') return null;
    await new Promise((resolve) => setTimeout(resolve, 600));
    return null;
  });
  const failed = await run();
  assert.equal(failed.status, 503, 'the request reports the failure');
  // The save step was still running when the request gave up; give it time to finish.
  await new Promise((resolve) => setTimeout(resolve, 800));
  setLlmOverride(null);
  const { rows } = await db.query("SELECT p.id, p.status, t.status AS thread FROM agent_proposals p JOIN agent_threads t ON t.id = p.thread_id WHERE p.user_id = $1 ORDER BY p.created_at DESC LIMIT 1", [demo.user.id]);
  // The late save committed a proposal for a thread that was already marked failed...
  assert.deepEqual([rows[0].status, rows[0].thread], ['pending', 'failed']);
  // ...and it is not stranded: it can still be approved.
  const proposal = (await api.call('GET', `/agent/proposals/${rows[0].id}`, { token: demo.token })).body;
  const decided = await api.call('POST', `/agent/proposals/${proposal.id}/approve`, { token: demo.token, body: { picks: picksOf(proposal) } });
  assert.equal(decided.status, 200);
});
