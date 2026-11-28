// End-to-end tests of the concierge and its approval gate, through real HTTP against a real
// (in-memory) database.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApi } from './helpers.js';
import { setPushSender } from '../src/features/notifications/push.js';
import { db } from '../src/db/index.js';

let api;
let demo;
const pushed = [];
const GOAL = 'Build my team for a fintech hack (need React + backend + pitch)';

const count = async (table) => (await db.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
const emailOf = (name) => `${name.split(' ')[0].toLowerCase()}@quorum.test`;
const run = (goal = GOAL, extra = {}) => api.call('POST', '/agent/run', { token: demo.token, body: { goal, ...extra } });
const picksOf = (proposal) => proposal.result.roles.filter((r) => r.pick).map((r) => ({ role: r.role, userId: r.pick.user.id, message: r.pick.draft }));

before(async () => {
  api = await startTestApi();
  demo = await api.login();
  setPushSender(async (messages) => pushed.push(...messages));
});
after(() => api.stop());

test('a run creates a pending proposal with an audit trail and sends nothing', async () => {
  const res = await run();
  assert.equal(res.status, 201);
  assert.equal(res.body.status, 'pending');
  assert.equal(res.body.version, 1);
  // The workflow chose its own steps: understand first, the proposal last, tools in between.
  const tools = res.body.steps.map((s) => s.tool);
  assert.equal(tools[0], 'understand');
  assert.equal(tools.at(-1), 'compose');
  for (const t of ['agent', 'search_candidates', 'match_team', 'check_availability', 'evaluate']) assert.ok(tools.includes(t), `ran ${t}`);
  assert.ok(res.body.steps.every((s) => s.detail && ['code', 'rules', 'llm'].includes(s.mode)));
  assert.ok(res.body.threadId, 'the proposal belongs to a workflow thread');
  assert.equal(res.body.result.evaluation.satisfied, true);
  assert.equal(res.body.result.agent.decidedBy, 'rules', 'no model is configured in tests');

  const { result } = res.body;
  assert.equal(result.roles.length, 3);
  for (const role of result.roles) {
    assert.ok(role.pick, `${role.role} has a pick`);
    assert.ok(role.pick.draft.length > 20);
    assert.ok(role.pick.reasons.length >= 2, 'every pick explains why');
    assert.notEqual(role.pick.user.id, demo.user.id, 'never suggests the requester');
    assert.equal(role.pick.user.email, undefined, 'never leaks email addresses');
  }
  const ids = result.roles.map((r) => r.pick.user.id);
  assert.equal(new Set(ids).size, ids.length, 'no one is picked twice');
  assert.ok(result.team.score > 0 && result.team.score <= 1);
  assert.ok(result.team.considered > 1, 'more than one team was compared');

  assert.equal(await count('messages'), 0);
  assert.equal(await count('notifications'), 0);
  assert.equal(await count("events WHERE type <> 'agent.step'"), 0, 'only progress events, which alert nobody');
  assert.equal(await count("team_members WHERE status = 'invited'"), 0);
  assert.equal(pushed.length, 0);
});

test('the same goal always produces the same team', async () => {
  const a = await run();
  const b = await run();
  const shape = (r) => [r.body.result.team.score, r.body.result.roles.map((x) => x.pick.user.id), r.body.result.kickoff];
  assert.deepEqual(shape(a), shape(b));
});

test('the kickoff slot is one in which every picked person and the requester are free', async () => {
  const res = await run();
  const { kickoff, team, roles } = res.body.result;
  assert.ok(kickoff?.forAll, 'the demo data has a slot that suits everyone');
  assert.ok(team.commonSlots.some((s) => s.day === kickoff.day && s.slot === kickoff.slot));
  const free = (profile) => profile.availability.some((s) => s.day === kickoff.day && s.slot === kickoff.slot);
  assert.ok(free(demo.user));
  for (const role of roles) {
    const profile = await api.call('GET', `/users/${role.pick.user.id}`, { token: demo.token });
    assert.ok(free(profile.body), `${role.pick.user.name} is free at the kickoff`);
  }
  assert.match(roles[0].pick.draft, new RegExp(kickoff.label));
});

test('refine by instruction makes a new version that honours the constraints', async () => {
  const first = (await run()).body;
  const leaveOut = first.result.roles[0].pick.user;
  const res = await api.call('POST', `/agent/proposals/${first.id}/refine`, {
    token: demo.token, body: { instruction: `more senior, weekends only, and without ${leaveOut.name.split(' ')[0]}` },
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.version, 2);
  assert.equal(res.body.rootId, first.id);
  const { result } = res.body;
  assert.equal(result.constraints.minExperience, 4);
  assert.equal(result.constraints.weekendsOnly, true);
  for (const role of result.roles) {
    if (!role.pick) continue;
    assert.ok(role.pick.user.experienceLevel >= 4);
    assert.notEqual(role.pick.user.id, leaveOut.id);
    assert.ok(role.alternates.every((a) => a.user.id !== leaveOut.id && a.user.experienceLevel >= 4));
  }
  assert.ok(result.team.commonSlots.every((s) => s.day >= 5), 'only weekend slots count');

  // The old version can no longer be approved or refined; history shows both.
  const old = await api.call('GET', `/agent/proposals/${first.id}`, { token: demo.token });
  assert.equal(old.body.status, 'superseded');
  assert.equal((await api.call('POST', `/agent/proposals/${first.id}/approve`, { token: demo.token, body: { picks: picksOf(first) } })).status, 409);
  assert.equal((await api.call('POST', `/agent/proposals/${first.id}/refine`, { token: demo.token, body: { instruction: 'more formal' } })).status, 409);
  const history = await api.call('GET', `/agent/proposals/${res.body.id}/history`, { token: demo.token });
  assert.deepEqual(history.body.items.map((h) => [h.version, h.status]), [[1, 'superseded'], [2, 'pending']]);
  assert.equal(await count('messages'), 0, 'refining sends nothing');
});

test('a tone-only change rewrites the messages and keeps the team', async () => {
  const first = (await run()).body;
  const res = await api.call('POST', `/agent/proposals/${first.id}/refine`, { token: demo.token, body: { instruction: 'make the messages more formal' } });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body.steps.map((s) => s.tool), ['understand', 'agent', 'compose'], 'the agent skips straight to rewriting');
  assert.deepEqual(res.body.result.roles.map((r) => r.pick.user.id), first.result.roles.map((r) => r.pick.user.id));
  assert.match(res.body.result.roles[0].pick.draft, /^Hello /);
  assert.equal(res.body.result.team.score, first.result.team.score);
});

test('pinning an alternate fixes that person and rebuilds the rest around them', async () => {
  const first = (await run()).body;
  const role = first.result.roles[1];
  const alternate = role.alternates[0].user;
  const res = await api.call('POST', `/agent/proposals/${first.id}/refine`, { token: demo.token, body: { pin: { role: role.role, userId: alternate.id } } });
  assert.equal(res.status, 201);
  assert.equal(res.body.result.roles[1].pick.user.id, alternate.id);
  assert.equal(res.body.steps[0].mode, 'user');
  assert.match(res.body.instruction, new RegExp(alternate.name));
  const ids = res.body.result.roles.map((r) => r.pick.user.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('refine rejects strangers, empty requests and instructions it cannot act on', async () => {
  const first = (await run()).body;
  const offered = new Set(first.result.roles.flatMap((r) => [r.pick, ...r.alternates]).map((m) => m.user.id));
  const people = await api.call('GET', '/users?limit=50', { token: demo.token });
  const stranger = people.body.items.find((u) => !offered.has(u.id) && u.id !== demo.user.id);
  const path = `/agent/proposals/${first.id}/refine`;
  assert.equal((await api.call('POST', path, { token: demo.token, body: { pin: { role: first.result.roles[0].role, userId: stranger.id } } })).status, 400);
  assert.equal((await api.call('POST', path, { token: demo.token, body: {} })).status, 400);
  assert.equal((await api.call('POST', path, { token: demo.token, body: { instruction: 'hmm interesting' } })).status, 400);
  // None of those attempts consumed the proposal.
  assert.equal((await api.call('GET', `/agent/proposals/${first.id}`, { token: demo.token })).body.status, 'pending');
});

test('approve sends exactly the approved messages, once, and books the kickoff', async () => {
  const proposal = (await run()).body;
  const picks = picksOf(proposal).slice(0, 2);
  picks[0].message = 'Edited by the user before sending.';
  const before = await count('messages');

  const res = await api.call('POST', `/agent/proposals/${proposal.id}/approve`, {
    token: demo.token, body: { picks, projectTitle: 'PayPal for hostels', includeKickoff: true },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.invitesSent, 2);
  assert.equal(res.body.kickoff.label, proposal.result.kickoff.label);
  assert.equal(await count('messages'), before + 2);

  const sent = await api.call('GET', '/messages?box=sent', { token: demo.token });
  assert.ok(sent.body.items.some((m) => m.body === 'Edited by the user before sending.' && m.aiDrafted));

  const project = await api.call('GET', `/projects/${res.body.projectId}`, { token: demo.token });
  assert.equal(project.body.title, 'PayPal for hostels');
  assert.deepEqual(project.body.members.map((m) => m.status).sort(), ['active', 'invited', 'invited']);
  assert.equal(project.body.kickoff.label, proposal.result.kickoff.label);

  // A double tap or a retry must not send again.
  const again = await api.call('POST', `/agent/proposals/${proposal.id}/approve`, { token: demo.token, body: { picks } });
  assert.equal(again.status, 409);
  assert.equal(await count('messages'), before + 2);
});

test('approve only accepts the person this version proposed, one per role', async () => {
  const proposal = (await run()).body;
  const role = proposal.result.roles[0];
  const before = await count('messages');
  const alternate = await api.call('POST', `/agent/proposals/${proposal.id}/approve`, {
    token: demo.token, body: { picks: [{ role: role.role, userId: role.alternates[0].user.id, message: 'hi there' }] },
  });
  assert.equal(alternate.status, 400, 'an alternate must be pinned through refine first, so it is on record');
  const twice = await api.call('POST', `/agent/proposals/${proposal.id}/approve`, {
    token: demo.token, body: { picks: [picksOf(proposal)[0], picksOf(proposal)[0]] },
  });
  assert.equal(twice.status, 400);
  assert.equal(await count('messages'), before);
  // The failed approvals rolled back, so the proposal is still pending.
  assert.equal((await api.call('GET', `/agent/proposals/${proposal.id}`, { token: demo.token })).body.status, 'pending');
});

test('another user cannot read, refine, approve or reject my proposal', async () => {
  const proposal = (await run()).body;
  const other = await api.login('riya@quorum.test');
  const base = `/agent/proposals/${proposal.id}`;
  assert.equal((await api.call('GET', base, { token: other.token })).status, 404);
  assert.equal((await api.call('GET', `${base}/history`, { token: other.token })).status, 404);
  assert.equal((await api.call('POST', `${base}/refine`, { token: other.token, body: { instruction: 'more senior' } })).status, 404);
  assert.equal((await api.call('POST', `${base}/approve`, { token: other.token, body: { picks: picksOf(proposal) } })).status, 404);
  assert.equal((await api.call('POST', `${base}/reject`, { token: other.token })).status, 404);
  // And the owner's proposal is still waiting.
  assert.equal((await api.call('GET', base, { token: demo.token })).body.status, 'pending');
});

test('a rejected proposal can never be approved', async () => {
  const proposal = (await run()).body;
  assert.equal((await api.call('POST', `/agent/proposals/${proposal.id}/reject`, { token: demo.token })).status, 200);
  assert.equal((await api.call('POST', `/agent/proposals/${proposal.id}/approve`, { token: demo.token, body: { picks: picksOf(proposal) } })).status, 409);
});

test('the invitee is notified, can accept, gets the calendar invite, and the owner hears back', async () => {
  const proposal = (await run('Need a designer for a healthtech app')).body;
  const role = proposal.result.roles[0];
  const approved = await api.call('POST', `/agent/proposals/${proposal.id}/approve`, { token: demo.token, body: { picks: picksOf(proposal), includeKickoff: true } });
  const them = await api.login(emailOf(role.pick.user.name));

  const notes = await api.call('GET', '/notifications', { token: them.token });
  assert.ok(notes.body.items.some((n) => n.type === 'team.invite_sent' && n.data.teamId === approved.body.teamId));
  const inbox = await api.call('GET', '/messages', { token: them.token });
  assert.ok(inbox.body.items.some((m) => m.body === role.pick.draft));

  // An invited person can already see the proposed time and download the invite; a stranger cannot.
  const page = await api.call('GET', `/projects/${approved.body.projectId}`, { token: them.token });
  assert.equal(page.body.kickoff.label, approved.body.kickoff.label);
  const stranger = await api.login('riya@quorum.test');
  assert.equal((await api.call('GET', `/projects/${approved.body.projectId}`, { token: stranger.token })).body.kickoff, null);
  assert.equal((await api.raw('GET', `/teams/${approved.body.teamId}/kickoff.ics`, stranger.token)).status, 403);
  const ics = await api.raw('GET', `/teams/${approved.body.teamId}/kickoff.ics`, them.token);
  assert.equal(ics.status, 200);
  assert.match(ics.headers.get('content-type'), /text\/calendar/);
  assert.match(ics.text, /BEGIN:VCALENDAR[\s\S]*BEGIN:VEVENT[\s\S]*DTSTART:\d{8}T\d{6}\r\n[\s\S]*END:VCALENDAR/);

  assert.equal((await api.call('POST', `/teams/${approved.body.teamId}/invite/respond`, { token: them.token, body: { accept: true } })).status, 204);
  const project = await api.call('GET', `/projects/${approved.body.projectId}`, { token: demo.token });
  assert.ok(project.body.members.some((m) => m.userId === role.pick.user.id && m.status === 'active'));
  assert.ok(project.body.roles.find((r) => r.role === role.role).filled);
  const mine = await api.call('GET', '/notifications', { token: demo.token });
  assert.ok(mine.body.items.some((n) => n.type === 'team.invite_accepted'));
});

test('push goes to registered devices only after approval', async () => {
  const proposal = (await run('Need a mobile developer for an edtech app')).body;
  const role = proposal.result.roles[0];
  const them = await api.login(emailOf(role.pick.user.name));
  await api.call('POST', '/me/device-token', { token: them.token, body: { token: 'ExponentPushToken[test-device]' } });
  pushed.length = 0;
  await api.call('POST', `/agent/proposals/${proposal.id}/approve`, { token: demo.token, body: { picks: picksOf(proposal) } });
  // Push is sent in the background after the response, so give it a moment.
  for (let i = 0; i < 50 && !pushed.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].to, 'ExponentPushToken[test-device]');
  assert.equal(pushed[0].data.type, 'team.invite_sent');
});

test('approving a second proposal does not contact someone who already declined', async () => {
  const created = await api.call('POST', '/projects', { token: demo.token, body: { title: 'Decline project', domain: 'healthtech', teamSize: 4, roles: [{ role: 'Designer', skills: ['Figma'] }] } });
  const goal = 'Need a designer for a healthtech app';
  const one = (await run(goal, { projectId: created.body.id })).body;
  const two = (await run(goal, { projectId: created.body.id })).body;
  const person = one.result.roles[0].pick.user;
  assert.equal(two.result.roles[0].pick.user.id, person.id, 'both proposals picked the same person');

  const first = await api.call('POST', `/agent/proposals/${one.id}/approve`, { token: demo.token, body: { picks: picksOf(one) } });
  assert.equal(first.body.invitesSent, 1);
  const them = await api.login(emailOf(person.name));
  await api.call('POST', `/teams/${first.body.teamId}/invite/respond`, { token: them.token, body: { accept: false } });

  const before = await count('messages');
  const second = await api.call('POST', `/agent/proposals/${two.id}/approve`, { token: demo.token, body: { picks: picksOf(two) } });
  assert.equal(second.status, 200);
  assert.equal(second.body.invitesSent, 0);
  assert.equal(await count('messages'), before);
});

test('the calendar invite keeps the date fixed at booking, and is safe against odd titles', async () => {
  const proposal = (await run('Need a designer for a healthtech app')).body;
  const approved = await api.call('POST', `/agent/proposals/${proposal.id}/approve`, {
    token: demo.token, body: { picks: picksOf(proposal), includeKickoff: true, projectTitle: 'Odd\rATTENDEE:mailto:x@example.com' },
  });
  const a = await api.raw('GET', `/teams/${approved.body.teamId}/kickoff.ics`, demo.token);
  const stored = (await db.query("SELECT to_char(kickoff_date, 'YYYYMMDD') AS d FROM teams WHERE id = $1", [approved.body.teamId])).rows[0].d;
  assert.match(a.text, new RegExp(`DTSTART:${stored}T`));
  assert.ok(!/\r(?!\n)/.test(a.text), 'no bare carriage return survives');
  assert.ok(!/^ATTENDEE/m.test(a.text));
});
