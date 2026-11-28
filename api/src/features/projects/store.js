import { db } from '../../db/index.js';

const SUMMARY = `
  p.id, p.title, p.domain, p.description, p.status,
  p.team_size AS "teamSize", p.created_at AS "createdAt",
  json_build_object('id', o.id, 'name', o.name) AS owner,
  t.id AS "teamId",
  COALESCE((
    SELECT json_agg(json_build_object('id', pr.id, 'role', pr.role, 'skills', pr.skills, 'filled', pr.filled) ORDER BY pr.role)
    FROM project_roles pr WHERE pr.project_id = p.id
  ), '[]'::json) AS roles,
  (SELECT count(*)::int FROM team_members tm WHERE tm.team_id = t.id AND tm.status = 'active') AS "memberCount"`;

const FROM = `FROM projects p JOIN users o ON o.id = p.owner_id JOIN teams t ON t.project_id = p.id`;

export const projectsStore = {
  async list({ q, domain, skill, status, limit, offset }, exec = db) {
    const where = [];
    const params = [];
    const add = (value, clause) => {
      params.push(value);
      where.push(clause(`$${params.length}`));
    };
    if (q) add(`%${q}%`, (p) => `(p.title ILIKE ${p} OR p.description ILIKE ${p})`);
    if (domain) add(domain, (p) => `p.domain = ${p}`);
    if (status) add(status, (p) => `p.status = ${p}`);
    // Array containment so the GIN index on project_roles.skills is used.
    if (skill) add(skill, (p) => `EXISTS (SELECT 1 FROM project_roles pr WHERE pr.project_id = p.id AND pr.skills @> ARRAY[${p}]::text[])`);
    params.push(limit + 1, offset);
    const { rows } = await exec.query(
      `SELECT ${SUMMARY} ${FROM}
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY p.created_at DESC, p.id LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return rows;
  },

  async findById(id, exec = db) {
    const { rows } = await exec.query(`SELECT ${SUMMARY} ${FROM} WHERE p.id = $1`, [id]);
    return rows[0] || null;
  },

  /** Row lock: serialises concurrent joins so a team can never exceed its size. */
  async lockById(id, exec) {
    const { rows } = await exec.query(
      'SELECT id, owner_id AS "ownerId", title, status, team_size AS "teamSize" FROM projects WHERE id = $1 FOR UPDATE',
      [id],
    );
    return rows[0] || null;
  },

  async create({ ownerId, title, domain, description, teamSize }, exec = db) {
    const { rows } = await exec.query(
      `INSERT INTO projects (owner_id, title, domain, description, team_size)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [ownerId, title, domain, description, teamSize],
    );
    return rows[0].id;
  },

  async addRoles(projectId, roles, exec = db) {
    for (const r of roles) {
      await exec.query('INSERT INTO project_roles (project_id, role, skills) VALUES ($1, $2, $3)', [projectId, r.role, r.skills]);
    }
  },

  async openRoleNames(projectId, exec = db) {
    const { rows } = await exec.query('SELECT role FROM project_roles WHERE project_id = $1 AND NOT filled', [projectId]);
    return rows.map((r) => r.role);
  },

  async setStatus(id, status, exec = db) {
    await exec.query('UPDATE projects SET status = $2 WHERE id = $1', [id, status]);
  },

  async markRoleFilled(projectId, role, exec = db) {
    await exec.query('UPDATE project_roles SET filled = true WHERE project_id = $1 AND lower(role) = lower($2)', [projectId, role]);
  },
};
