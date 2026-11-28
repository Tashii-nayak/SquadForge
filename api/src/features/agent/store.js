import { db } from '../../db/index.js';

const COLUMNS = `p.id, p.user_id AS "userId", p.project_id AS "projectId", COALESCE(p.root_id, p.id) AS "rootId", p.version, p.thread_id AS "threadId",
  p.goal, p.instruction, p.result, p.status, p.created_at AS "createdAt", p.decided_at AS "decidedAt"`;

const STEPS = `COALESCE((
    SELECT json_agg(json_build_object('tool', s.tool, 'label', s.label, 'detail', s.detail, 'mode', s.mode, 'ms', s.ms) ORDER BY s.seq)
    FROM agent_steps s WHERE s.proposal_id = p.id
  ), '[]'::json) AS steps`;

export const agentStore = {
  /** Store one version of a proposal together with its audit trail. */
  async create({ userId, projectId, rootId = null, version = 1, goal, instruction = null, result, steps, threadId = null }, exec) {
    const { rows } = await exec.query(
      `INSERT INTO agent_proposals (user_id, project_id, root_id, version, goal, instruction, result, thread_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [userId, projectId || null, rootId, version, goal, instruction, JSON.stringify(result), threadId],
    );
    const { id } = rows[0];
    await exec.query(
      `INSERT INTO agent_steps (proposal_id, seq, tool, label, detail, mode, ms)
       SELECT $1, t.seq, t.tool, t.label, t.detail, t.mode, t.ms
       FROM unnest($2::int[], $3::text[], $4::text[], $5::text[], $6::text[], $7::int[]) AS t(seq, tool, label, detail, mode, ms)`,
      [id, steps.map((_, i) => i + 1), steps.map((s) => s.tool), steps.map((s) => s.label), steps.map((s) => s.detail), steps.map((s) => s.mode), steps.map((s) => s.ms)],
    );
    return id;
  },

  async findForUser(id, userId, exec = db) {
    const { rows } = await exec.query(`SELECT ${COLUMNS}, ${STEPS} FROM agent_proposals p WHERE p.id = $1 AND p.user_id = $2`, [id, userId]);
    return rows[0] || null;
  },

  /** Every version in a thread, oldest first, without the heavy result body. */
  async history(rootId, userId, exec = db) {
    const { rows } = await exec.query(
      `SELECT p.id, p.version, p.instruction, p.status, p.created_at AS "createdAt",
              (p.result->'team'->>'score')::float AS "teamScore"
       FROM agent_proposals p
       WHERE p.user_id = $2 AND (p.id = $1 OR p.root_id = $1)
       ORDER BY p.version`,
      [rootId, userId],
    );
    return rows;
  },

  /** The latest version of each thread. */
  async listForUser(userId, exec = db) {
    const { rows } = await exec.query(
      `SELECT p.id, p.goal, p.status, p.version, p.project_id AS "projectId", p.created_at AS "createdAt",
              (p.result->'team'->>'score')::float AS "teamScore"
       FROM agent_proposals p
       WHERE p.user_id = $1 AND p.status <> 'superseded'
       ORDER BY p.created_at DESC LIMIT 20`,
      [userId],
    );
    return rows;
  },

  /**
   * Move pending -> approved / rejected / superseded exactly once. The WHERE clause is the lock:
   * a second attempt (double tap, retry, two devices) updates zero rows and the caller rejects it.
   */
  async decide(id, userId, status, exec = db) {
    const { rows } = await exec.query(
      `UPDATE agent_proposals p SET status = $3, decided_at = now()
       WHERE p.id = $1 AND p.user_id = $2 AND p.status = 'pending' RETURNING ${COLUMNS}`,
      [id, userId, status],
    );
    return rows[0] || null;
  },

  async setProject(id, projectId, exec = db) {
    await exec.query('UPDATE agent_proposals SET project_id = $2 WHERE id = $1', [id, projectId]);
  },
};
