// A persistent LangGraph checkpointer on top of the app's own database layer.
//
// It extends LangGraph's MemorySaver, so the library's own logic for ordering writes, pending
// sends and resuming stays in charge, and adds two things:
//   - every checkpoint and every pending write is also written to Postgres (graph_checkpoints,
//     graph_writes) before the call returns;
//   - before LangGraph reads a thread, that thread is reloaded from Postgres.
// So a workflow paused for approval survives a restart, and any instance can resume it.
// It uses `db` (node-postgres in production, embedded PGlite locally), which the official
// Postgres saver cannot, because it talks to node-postgres directly.
import { MemorySaver } from '@langchain/langgraph';
import { db } from '../../../db/index.js';

const key = (threadId, ns, checkpointId) => JSON.stringify([threadId, ns, checkpointId]);

/** The serializer returns bytes (or occasionally a string); both are stored as tagged text. */
function encode(value) {
  if (typeof value === 'string') return `s:${value}`;
  return `b:${Buffer.from(value).toString('base64')}`;
}
function decode(text) {
  return text.startsWith('s:') ? text.slice(2) : new Uint8Array(Buffer.from(text.slice(2), 'base64'));
}

const withNs = (config) => ({ ...config, configurable: { ...config.configurable, checkpoint_ns: config.configurable?.checkpoint_ns ?? '' } });

export class PostgresCheckpointSaver extends MemorySaver {
  /** Replace the in-memory copy of one thread with what is in the database. */
  async load(threadId) {
    if (typeof threadId !== 'string' || !threadId) return;
    this.release(threadId);
    const [checkpoints, writes] = await Promise.all([
      db.query('SELECT checkpoint_ns, checkpoint_id, parent_checkpoint_id, checkpoint, metadata FROM graph_checkpoints WHERE thread_id = $1', [threadId]),
      db.query('SELECT checkpoint_ns, checkpoint_id, task_id, idx, channel, value, task_path FROM graph_writes WHERE thread_id = $1', [threadId]),
    ]);
    if (!checkpoints.rows.length) return;
    const byNs = Object.create(null);
    for (const r of checkpoints.rows) {
      byNs[r.checkpoint_ns] ??= Object.create(null);
      byNs[r.checkpoint_ns][r.checkpoint_id] = [decode(r.checkpoint), decode(r.metadata), r.parent_checkpoint_id ?? undefined];
    }
    this.storage[threadId] = byNs;
    for (const w of writes.rows) {
      const outer = key(threadId, w.checkpoint_ns, w.checkpoint_id);
      this.writes[outer] ??= Object.create(null);
      this.writes[outer][`${w.task_id},${w.idx}`] = [w.task_id, w.channel, decode(w.value), w.task_path];
    }
  }

  /** Drop the in-memory copy of a thread (the database copy is kept). */
  release(threadId) {
    delete this.storage[threadId];
    for (const k of Object.keys(this.writes)) if (JSON.parse(k)[0] === threadId) delete this.writes[k];
  }

  async getTuple(config) {
    await this.load(config.configurable?.thread_id);
    return super.getTuple(withNs(config));
  }

  async *list(config, options) {
    await this.load(config.configurable?.thread_id);
    yield* super.list(config, options);
  }

  async getDeltaChannelHistory(options) {
    await this.load(options.config?.configurable?.thread_id);
    return super.getDeltaChannelHistory(options);
  }

  async put(config, checkpoint, metadata, newVersions) {
    const next = await super.put(withNs(config), checkpoint, metadata, newVersions);
    const { thread_id: threadId, checkpoint_ns: ns, checkpoint_id: id } = next.configurable;
    const [serialized, serializedMetadata, parentId] = this.storage[threadId][ns][id];
    await db.query(
      `INSERT INTO graph_checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, checkpoint, metadata)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
      [threadId, ns, id, parentId ?? null, encode(serialized), encode(serializedMetadata)],
    );
    return next;
  }

  async putWrites(config, writes, taskId, taskPath) {
    const normalised = withNs(config);
    await super.putWrites(normalised, writes, taskId, taskPath);
    const { thread_id: threadId, checkpoint_ns: ns, checkpoint_id: id } = normalised.configurable;
    const stored = this.writes[key(threadId, ns, id)] ?? {};
    for (const [inner, [task, channel, value, path]] of Object.entries(stored)) {
      if (task !== taskId) continue;
      const idx = Number(inner.slice(inner.lastIndexOf(',') + 1));
      // Special writes (errors, interrupts) use negative indexes and may be replaced; ordinary ones never are.
      await db.query(
        `INSERT INTO graph_writes (thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, value, task_path)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
         DO UPDATE SET channel = EXCLUDED.channel, value = EXCLUDED.value, task_path = EXCLUDED.task_path WHERE EXCLUDED.idx < 0`,
        [threadId, ns, id, task, idx, channel, encode(value), path ?? ''],
      );
    }
  }

  async deleteThread(threadId) {
    await super.deleteThread(threadId);
    await db.query('DELETE FROM graph_writes WHERE thread_id = $1', [threadId]);
    await db.query('DELETE FROM graph_checkpoints WHERE thread_id = $1', [threadId]);
  }
}
