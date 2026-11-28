import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApi } from './helpers.js';

let api;
let owner;
let project;

before(async () => {
  api = await startTestApi();
  owner = await api.login();
  const res = await api.call('POST', '/projects', {
    token: owner.token,
    body: { title: 'Test project', domain: 'fintech', description: 'x', teamSize: 2, roles: [{ role: 'Designer', skills: ['Figma'] }] },
  });
  project = res.body;
});
after(() => api.stop());

test('requests without a valid token are rejected', async () => {
  assert.equal((await api.call('GET', '/projects')).status, 401);
  assert.equal((await api.call('GET', '/projects', { token: 'not-a-token' })).status, 401);
});

test('invalid input is rejected with field-level details', async () => {
  const res = await api.call('POST', '/projects', { token: owner.token, body: { title: 'x', domain: 'nope' } });
  assert.equal(res.status, 400);
  assert.deepEqual(res.body.error.details.map((d) => d.field).sort(), ['domain', 'title']);
});

test('registration hashes the password and rejects duplicates', async () => {
  const body = { name: 'New Person', email: 'New.Person@example.com', password: 'longenough' };
  const first = await api.call('POST', '/auth/register', { body });
  assert.equal(first.status, 201);
  assert.equal(first.body.user.email, 'new.person@example.com');
  assert.equal(first.body.user.passwordHash, undefined);
  assert.equal((await api.call('POST', '/auth/register', { body })).status, 409);
  assert.equal((await api.call('POST', '/auth/login', { body: { email: body.email, password: 'wrong-password' } })).status, 401);
});

test('only team members can see the join code', async () => {
  assert.match(project.joinCode, /^[A-Z2-9]{8}$/);
  const outsider = await api.login('riya@quorum.test');
  const seen = await api.call('GET', `/projects/${project.id}`, { token: outsider.token });
  assert.equal(seen.body.joinCode, null);
});

test('joining by code works once, is idempotent, and respects team size', async () => {
  const riya = await api.login('riya@quorum.test');
  const joined = await api.call('POST', '/teams/join', { token: riya.token, body: { code: project.joinCode.toLowerCase() } });
  assert.equal(joined.status, 200);
  assert.equal(joined.body.alreadyMember, false);
  const again = await api.call('POST', '/teams/join', { token: riya.token, body: { code: project.joinCode } });
  assert.equal(again.body.alreadyMember, true);

  // teamSize is 2 (owner + riya), so the next person is turned away and the project shows as full.
  const kabir = await api.login('kabir@quorum.test');
  const full = await api.call('POST', '/teams/join', { token: kabir.token, body: { code: project.joinCode } });
  assert.equal(full.status, 409);
  const after = await api.call('GET', `/projects/${project.id}`, { token: owner.token });
  assert.equal(after.body.status, 'full');
  assert.equal(after.body.memberCount, 2);

  const notes = await api.call('GET', '/notifications', { token: owner.token });
  assert.ok(notes.body.items.some((n) => n.type === 'team.member_joined'));
});

test('a wrong code is a 404', async () => {
  const riya = await api.login('riya@quorum.test');
  assert.equal((await api.call('POST', '/teams/join', { token: riya.token, body: { code: 'ZZZZZZZZ' } })).status, 404);
});

test('join request: only the owner can approve it', async () => {
  const created = await api.call('POST', '/projects', {
    token: owner.token, body: { title: 'Second project', domain: 'ai', teamSize: 3, roles: [{ role: 'Backend developer', skills: ['Node.js'] }] },
  });
  const kabir = await api.login('kabir@quorum.test');
  const meera = await api.login('meera@quorum.test');
  assert.equal((await api.call('POST', `/projects/${created.body.id}/join-requests`, { token: kabir.token, body: { role: 'Backend developer' } })).status, 202);
  assert.equal((await api.call('POST', `/projects/${created.body.id}/join-requests`, { token: kabir.token, body: {} })).status, 409);

  const path = `/teams/${created.body.teamId}/members/${kabir.user.id}/decision`;
  assert.equal((await api.call('POST', path, { token: meera.token, body: { approve: true } })).status, 403);
  assert.equal((await api.call('POST', path, { token: kabir.token, body: { approve: true } })).status, 403);
  assert.equal((await api.call('POST', path, { token: owner.token, body: { approve: true } })).status, 204);

  const mine = await api.call('GET', '/teams/mine', { token: kabir.token });
  assert.ok(mine.body.items.some((t) => t.projectId === created.body.id && t.status === 'active'));
  // Pending members are hidden from non-owners.
  const outsiderView = await api.call('GET', `/projects/${created.body.id}`, { token: meera.token });
  assert.ok(outsiderView.body.members.every((m) => m.status === 'active'));
});

test('profile update replaces skills and availability and rejects unknown skills', async () => {
  const ok = await api.call('PUT', '/me', {
    token: owner.token,
    body: { headline: 'Updated', skills: [{ name: 'react', level: 5 }], availability: [{ day: 0, slot: 0 }, { day: 0, slot: 0 }] },
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.skills.map((s) => s.name), ['React']);
  assert.equal(ok.body.availability.length, 1);
  const bad = await api.call('PUT', '/me', { token: owner.token, body: { skills: [{ name: 'Telepathy', level: 3 }] } });
  assert.equal(bad.status, 400);
});

test('project feed filters by domain and skill and paginates', async () => {
  const fintech = await api.call('GET', '/projects?domain=fintech', { token: owner.token });
  assert.ok(fintech.body.items.length >= 3 && fintech.body.items.every((p) => p.domain === 'fintech'));
  const react = await api.call('GET', '/projects?skill=React', { token: owner.token });
  assert.ok(react.body.items.every((p) => p.roles.some((r) => r.skills.includes('React'))));
  const page = await api.call('GET', '/projects?limit=5', { token: owner.token });
  assert.equal(page.body.items.length, 5);
  assert.equal(page.body.hasMore, true);
});

test('a join request must name an open role, and cannot claim to be the owner', async () => {
  const created = await api.call('POST', '/projects', {
    token: owner.token, body: { title: 'Role check project', domain: 'ai', teamSize: 4, roles: [{ role: 'Designer', skills: ['Figma'] }] },
  });
  const tanvi = await api.login('tanvi@quorum.test');
  const path = `/projects/${created.body.id}/join-requests`;
  assert.equal((await api.call('POST', path, { token: tanvi.token, body: { role: 'Owner' } })).status, 400);
  assert.equal((await api.call('POST', path, { token: owner.token, body: {} })).status, 409, 'the owner cannot request to join');
  assert.equal((await api.call('POST', path, { token: tanvi.token, body: { role: 'Designer' } })).status, 202);
});

test('only the owner sees how many requests are pending', async () => {
  const created = await api.call('POST', '/projects', { token: owner.token, body: { title: 'Pending count project', domain: 'ai', teamSize: 5, roles: [] } });
  const dev = await api.login('dev@quorum.test');
  const pooja = await api.login('pooja@quorum.test');
  await api.call('POST', `/projects/${created.body.id}/join-requests`, { token: dev.token, body: {} });
  await api.call('POST', `/projects/${created.body.id}/join-requests`, { token: pooja.token, body: {} });
  const find = async (token) => (await api.call('GET', '/teams/mine', { token })).body.items.find((t) => t.projectId === created.body.id);
  assert.equal((await find(owner.token)).pendingRequests, 2);
  assert.equal((await find(dev.token)).pendingRequests, 0);
});

test('duplicate role names are rejected when creating a project', async () => {
  const res = await api.call('POST', '/projects', {
    token: owner.token, body: { title: 'Dup roles', domain: 'ai', roles: [{ role: 'Designer', skills: [] }, { role: 'designer', skills: [] }] },
  });
  assert.equal(res.status, 400);
});

test('a token for a deleted account is rejected with 401, not a 500', async () => {
  const reg = await api.call('POST', '/auth/register', { body: { name: 'Gone Soon', email: 'gone@example.com', password: 'longenough' } });
  const { db } = await import('../src/db/index.js');
  await db.query('DELETE FROM users WHERE id = $1', [reg.body.user.id]);
  assert.equal((await api.call('GET', '/me', { token: reg.body.token })).status, 401);
  assert.equal((await api.call('POST', '/agent/run', { token: reg.body.token, body: { goal: 'need a React developer' } })).status, 401);
  assert.equal((await api.call('PUT', '/me', { token: reg.body.token, body: { headline: 'x' } })).status, 401);
});

test('notification polling: a row is not newer than its own timestamp', async () => {
  const riya = await api.login('riya@quorum.test');
  const { db } = await import('../src/db/index.js');
  // Force microsecond precision, as a real PostgreSQL server would store.
  await db.query(`INSERT INTO notifications (user_id, type, title, body, created_at)
                  VALUES ($1, 'test', 't', 'b', date_trunc('milliseconds', now()) + interval '456 microseconds')`, [riya.user.id]);
  const first = await api.call('GET', '/notifications', { token: riya.token });
  const newest = first.body.items[0];
  const again = await api.call('GET', `/notifications?since=${encodeURIComponent(newest.createdAt)}`, { token: riya.token });
  assert.equal(again.body.items.length, 0);
});
