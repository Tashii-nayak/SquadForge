import { db } from '../../db/index.js';

const COLUMNS = 'id, user_id AS "userId", type, title, body, data, read, created_at AS "createdAt"';

export const notificationsStore = {
  async create({ userId, type, title, body, data = {} }, exec = db) {
    const { rows } = await exec.query(
      `INSERT INTO notifications (user_id, type, title, body, data) VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
      [userId, type, title, body, JSON.stringify(data)],
    );
    return rows[0];
  },

  async listForUser(userId, { since, limit = 30 } = {}, exec = db) {
    const { rows } = await exec.query(
      `SELECT ${COLUMNS} FROM notifications
       -- The client's cursor is a JSON timestamp (milliseconds); the column stores microseconds.
       -- Compare at millisecond precision, or a row would be "newer" than its own timestamp.
       WHERE user_id = $1 AND ($2::timestamptz IS NULL OR date_trunc('milliseconds', created_at) > $2)
       ORDER BY created_at DESC LIMIT $3`,
      [userId, since || null, limit],
    );
    return rows;
  },

  async unreadCount(userId, exec = db) {
    const { rows } = await exec.query('SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND NOT read', [userId]);
    return rows[0].n;
  },

  async markAllRead(userId, exec = db) {
    await exec.query('UPDATE notifications SET read = true WHERE user_id = $1 AND NOT read', [userId]);
  },
};
