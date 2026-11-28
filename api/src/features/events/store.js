import { db } from '../../db/index.js';

const COLUMNS = 'id, type, payload, created_at AS "createdAt"';

export const eventsStore = {
  async append({ type, actorId, recipients, payload }, exec) {
    const { rows } = await exec.query(
      `INSERT INTO events (type, actor_id, recipients, payload) VALUES ($1, $2, $3::uuid[], $4) RETURNING ${COLUMNS}`,
      [type, actorId, recipients, JSON.stringify(payload)],
    );
    return rows[0];
  },

  /** Events this user may see, newer than `after`, oldest first. This is what a reconnecting client replays. */
  async forUserAfter(userId, after, limit = 100, exec = db) {
    const { rows } = await exec.query(
      `SELECT ${COLUMNS} FROM events
       WHERE id > $2 AND recipients @> ARRAY[$1]::uuid[]
       ORDER BY id LIMIT $3`,
      [userId, after, limit],
    );
    return rows;
  },

  /** The newest event this user may see (never the global position, which would leak activity volume). */
  async latestIdFor(userId, exec = db) {
    const { rows } = await exec.query('SELECT COALESCE(max(id), 0)::int AS id FROM events WHERE recipients @> ARRAY[$1]::uuid[]', [userId]);
    return rows[0].id;
  },
};
