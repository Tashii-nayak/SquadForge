// The event log and the live stream.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApi } from './helpers.js';
import { hub } from '../src/features/events/hub.js';
import { transaction, db } from '../src/db/index.js';
import { emit } from '../src/features/events/emit.js';

let api;
let owner;
let riya;
let project;

/** Open the stream and collect events until `until(events)` is true or the timeout passes. */
async function listen(token, { after: afterId, until, onOpen, timeoutMs = 3000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const events = [];
  try {
    const res = await fetch(`${api.base}/events/stream${afterId === undefined ? '' : `?after=${afterId}`}`, {
      headers: { authorization: `Bearer ${token}` }, signal: controller.signal,
    });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let opened = false;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut;
      while ((cut = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        const type = block.match(/^event: (.+)$/m)?.[1];
        const data = block.match(/^data: (.+)$/m)?.[1];
        if (type && data) events.push({ type, ...JSON.parse(data) });
        if (type === 'ready' && !opened) {
          opened = true;
          await onOpen?.();
        }
      }
      if (until(events)) break;
    }
  } catch (err) {
    if (err.name !== 'AbortError') throw err;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  return events;
}

before(async () => {
  api = await startTestApi();
  owner = await api.login();
  riya = await api.login('riya@quorum.test');
  project = (await api.call('POST', '/projects', { token: owner.token, body: { title: 'Stream project', domain: 'ai', teamSize: 4, roles: [] } })).body;
});
after(() => api.stop());

test('the stream needs a valid token', async () => {
  assert.equal((await fetch(`${api.base}/events/stream`)).status, 401);
});

test('a live event reaches the owner the moment someone joins', async () => {
  const events = await listen(owner.token, {
    onOpen: () => api.call('POST', '/teams/join', { token: riya.token, body: { code: project.joinCode } }),
    until: (list) => list.some((e) => e.type === 'team.member_joined'),
  });
  assert.equal(events[0].type, 'ready');
  const joined = events.find((e) => e.type === 'team.member_joined');
  assert.ok(joined, 'the join arrived over the stream');
  assert.equal(joined.payload.projectId, project.id);
  assert.match(joined.payload.body, /Riya/);
  assert.deepEqual(joined.payload.notified, [owner.user.id]);
});

test('events are private to their recipients', async () => {
  const kabir = await api.login('kabir@quorum.test');
  const mine = await api.call('GET', '/events?after=0', { token: owner.token });
  const theirs = await api.call('GET', '/events?after=0', { token: kabir.token });
  assert.ok(mine.body.items.some((e) => e.type === 'team.member_joined'));
  assert.equal(theirs.body.items.length, 0);
});

test('a reconnecting client replays what it missed, then stays live', async () => {
  const before = (await api.call('GET', '/events?after=0', { token: owner.token })).body.latestId;
  const kabir = await api.login('kabir@quorum.test');
  await api.call('POST', '/teams/join', { token: kabir.token, body: { code: project.joinCode } }); // happens while "offline"
  const events = await listen(owner.token, { after: before, until: (list) => list.some((e) => e.type === 'ready') });
  // The server replays a little more than asked (commit order can differ from id order), so the
  // client may see events it already handled; exactly one is new.
  const fresh = events.filter((e) => e.type === 'team.member_joined' && e.id > before);
  assert.equal(fresh.length, 1);
  assert.match(fresh[0].payload.body, /Kabir/);
  assert.ok(events.some((e) => e.type === 'team.member_joined' && e.id <= before), 'the overlap window is replayed too');
});

test('a watcher sees the event but is not alerted', async () => {
  // Riya is an active member, so her screens refresh when Kabir joins; only the owner is notified.
  const seen = await api.call('GET', '/events?after=0', { token: riya.token });
  const kabirJoined = seen.body.items.find((e) => e.type === 'team.member_joined' && /Kabir/.test(e.payload.body));
  assert.ok(kabirJoined);
  assert.ok(!kabirJoined.payload.notified.includes(riya.user.id));
  const notes = await api.call('GET', '/notifications', { token: riya.token });
  assert.ok(!notes.body.items.some((n) => /Kabir/.test(n.body)));
});

test('an event from a rolled-back transaction is never stored or delivered', async () => {
  const before = (await db.query('SELECT count(*)::int AS n FROM events')).rows[0].n;
  const delivered = [];
  const original = hub.publish;
  hub.publish = (event) => delivered.push(event);
  try {
    await assert.rejects(transaction(async (tx) => {
      await emit(tx, { type: 'test.rolled_back', notify: [owner.user.id], title: 't', body: 'b' });
      throw new Error('boom');
    }), /boom/);
  } finally {
    hub.publish = original;
  }
  assert.equal(delivered.length, 0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM events')).rows[0].n, before);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM notifications WHERE type = 'test.rolled_back'")).rows[0].n, 0);
});

test('a stream beyond the per-user cap retires the oldest, and publishing to it does not crash', async () => {
  const controllers = [];
  const open = async () => {
    const c = new AbortController();
    controllers.push(c);
    const res = await fetch(`${api.base}/events/stream`, { headers: { authorization: `Bearer ${owner.token}` }, signal: c.signal });
    const reader = res.body.getReader();
    await reader.read();
    return reader;
  };
  const first = await open();
  for (let i = 0; i < 3; i += 1) await open();
  assert.equal(hub.connectionCount(), 3, 'never more than the cap');
  // The first stream was told it was evicted and then ended.
  let text = '';
  for (;;) {
    const { value, done } = await first.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  assert.match(text, /event: evicted/);
  // An event for this user right now must not throw (writing to an ended stream used to).
  const tanvi = await api.login('tanvi@quorum.test');
  assert.equal((await api.call('POST', '/teams/join', { token: tanvi.token, body: { code: project.joinCode } })).status, 200);
  assert.equal((await api.call('GET', '/health')).status, 200);
  for (const c of controllers) c.abort();
});

test('out-of-range cursors are rejected cleanly', async () => {
  assert.equal((await api.call('GET', '/events?after=99999999999', { token: owner.token })).status, 400);
  assert.equal((await fetch(`${api.base}/events/stream?after=99999999999`, { headers: { authorization: `Bearer ${owner.token}` } })).status, 400);
});

test('the position a client is given is its own, not the global one', async () => {
  const fresh = await api.call('POST', '/auth/register', { body: { name: 'Fresh Person', email: 'fresh@example.com', password: 'longenough' } });
  const res = await api.call('GET', '/events?after=0', { token: fresh.body.token });
  assert.equal(res.body.latestId, 0);
});

test('a long backlog is replayed in full and in order', async () => {
  const { emit: emitEvent } = await import('../src/features/events/emit.js');
  const start = (await api.call('GET', '/events?after=0', { token: riya.token })).body.latestId;
  await transaction(async (tx) => {
    for (let i = 0; i < 130; i += 1) await emitEvent(tx, { type: 'test.bulk', watchers: [riya.user.id], payload: { n: i } });
  });
  const events = await listen(riya.token, { after: start, until: (list) => list.some((e) => e.type === 'ready'), timeoutMs: 6000 });
  const bulk = events.filter((e) => e.type === 'test.bulk');
  assert.equal(bulk.length, 130);
  assert.deepEqual(bulk.map((e) => e.id), [...bulk.map((e) => e.id)].sort((a, b) => a - b));
});

test('streams are closed on shutdown so the server can exit', async () => {
  const controller = new AbortController();
  const res = await fetch(`${api.base}/events/stream`, { headers: { authorization: `Bearer ${owner.token}` }, signal: controller.signal });
  const reader = res.body.getReader();
  await reader.read();
  assert.ok(hub.connectionCount() >= 1);
  hub.closeAll();
  let ended = false;
  for (let i = 0; i < 5 && !ended; i += 1) ended = (await reader.read()).done;
  assert.ok(ended, 'the stream ended');
  assert.equal(hub.connectionCount(), 0);
  controller.abort();
});
