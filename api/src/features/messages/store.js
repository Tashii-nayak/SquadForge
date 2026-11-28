import { db } from '../../db/index.js';

export const messagesStore = {
  async create({ fromId, toId, body, aiDrafted = false, proposalId = null }, exec = db) {
    const { rows } = await exec.query(
      `INSERT INTO messages (from_id, to_id, body, ai_drafted, proposal_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [fromId, toId, body, aiDrafted, proposalId],
    );
    return rows[0].id;
  },

  async list(userId, box, exec = db) {
    const mine = box === 'sent' ? 'm.from_id' : 'm.to_id';
    const other = box === 'sent' ? 'm.to_id' : 'm.from_id';
    const { rows } = await exec.query(
      `SELECT m.id, m.body, m.ai_drafted AS "aiDrafted", m.created_at AS "createdAt",
              json_build_object('id', u.id, 'name', u.name, 'headline', u.headline) AS "otherUser"
       FROM messages m JOIN users u ON u.id = ${other}
       WHERE ${mine} = $1
       ORDER BY m.created_at DESC LIMIT 50`,
      [userId],
    );
    return rows;
  },
};
