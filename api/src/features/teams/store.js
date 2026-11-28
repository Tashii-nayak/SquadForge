import { db } from '../../db/index.js';

const TEAM = `id, project_id AS "projectId", join_code AS "joinCode", kickoff_day AS "kickoffDay", kickoff_slot AS "kickoffSlot",
  to_char(kickoff_date, 'YYYYMMDD') AS "kickoffYmd"`;

export const teamsStore = {
  async create(projectId, joinCode, exec = db) {
    const { rows } = await exec.query('INSERT INTO teams (project_id, join_code) VALUES ($1, $2) RETURNING id', [projectId, joinCode]);
    return rows[0].id;
  },

  async findById(id, exec = db) {
    const { rows } = await exec.query(`SELECT ${TEAM} FROM teams WHERE id = $1`, [id]);
    return rows[0] || null;
  },

  async findByProject(projectId, exec = db) {
    const { rows } = await exec.query(`SELECT ${TEAM} FROM teams WHERE project_id = $1`, [projectId]);
    return rows[0] || null;
  },

  async findByJoinCode(code, exec = db) {
    const { rows } = await exec.query(`SELECT ${TEAM} FROM teams WHERE join_code = $1`, [code]);
    return rows[0] || null;
  },

  async setKickoff(id, { day, slot, ymd }, exec = db) {
    await exec.query("UPDATE teams SET kickoff_day = $2, kickoff_slot = $3, kickoff_date = to_date($4, 'YYYYMMDD') WHERE id = $1", [id, day, slot, ymd]);
  },

  async activeMemberIds(teamId, exec = db) {
    const { rows } = await exec.query("SELECT user_id FROM team_members WHERE team_id = $1 AND status = 'active'", [teamId]);
    return rows.map((r) => r.user_id);
  },

  async members(teamId, exec = db) {
    const { rows } = await exec.query(
      `SELECT tm.user_id AS "userId", u.name, u.headline, tm.role, tm.status
       FROM team_members tm JOIN users u ON u.id = tm.user_id
       WHERE tm.team_id = $1
       ORDER BY (tm.role = 'Owner') DESC, tm.created_at, u.name`,
      [teamId],
    );
    return rows;
  },

  async member(teamId, userId, exec = db) {
    const { rows } = await exec.query('SELECT role, status FROM team_members WHERE team_id = $1 AND user_id = $2', [teamId, userId]);
    return rows[0] || null;
  },

  async activeCount(teamId, exec = db) {
    const { rows } = await exec.query("SELECT count(*)::int AS n FROM team_members WHERE team_id = $1 AND status = 'active'", [teamId]);
    return rows[0].n;
  },

  async upsertMember({ teamId, userId, role, status }, exec = db) {
    await exec.query(
      `INSERT INTO team_members (team_id, user_id, role, status) VALUES ($1, $2, $3, $4)
       ON CONFLICT (team_id, user_id) DO UPDATE SET role = EXCLUDED.role, status = EXCLUDED.status`,
      [teamId, userId, role, status],
    );
  },

  async setStatus(teamId, userId, status, exec = db) {
    await exec.query('UPDATE team_members SET status = $3 WHERE team_id = $1 AND user_id = $2', [teamId, userId, status]);
  },

  /** Every team the user belongs to or has a pending invite/request for. */
  async forUser(userId, exec = db) {
    const { rows } = await exec.query(
      `SELECT t.id AS "teamId", p.id AS "projectId", p.title, p.domain, p.status AS "projectStatus",
              p.team_size AS "teamSize", tm.role, tm.status,
              (p.owner_id = $1) AS "isOwner",
              (SELECT count(*)::int FROM team_members x WHERE x.team_id = t.id AND x.status = 'active') AS "memberCount",
              -- Pending requests are the owner's business only.
              CASE WHEN p.owner_id = $1
                   THEN (SELECT count(*)::int FROM team_members x WHERE x.team_id = t.id AND x.status = 'requested')
                   ELSE 0 END AS "pendingRequests"
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       JOIN projects p ON p.id = t.project_id
       WHERE tm.user_id = $1 AND tm.status <> 'declined'
       ORDER BY tm.created_at DESC`,
      [userId],
    );
    return rows;
  },
};
