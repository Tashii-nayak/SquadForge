import { db } from '../../db/index.js';

// Public profile: never includes email or password hash.
const PROFILE_COLUMNS = `
  u.id, u.name, u.headline, u.bio, u.interests,
  u.experience_level AS "experienceLevel",
  COALESCE((
    SELECT json_agg(json_build_object('name', s.name, 'category', s.category, 'level', us.level) ORDER BY s.name)
    FROM user_skills us JOIN skills s ON s.id = us.skill_id WHERE us.user_id = u.id
  ), '[]'::json) AS skills,
  COALESCE((
    SELECT json_agg(json_build_object('day', a.day, 'slot', a.slot) ORDER BY a.day, a.slot)
    FROM availability a WHERE a.user_id = u.id
  ), '[]'::json) AS availability`;

export const usersStore = {
  async create({ name, email, passwordHash }, exec = db) {
    const { rows } = await exec.query(
      'INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3) RETURNING id',
      [name, email, passwordHash],
    );
    return rows[0].id;
  },

  async findCredentialsByEmail(email, exec = db) {
    const { rows } = await exec.query(
      'SELECT id, password_hash AS "passwordHash" FROM users WHERE email = $1',
      [email],
    );
    return rows[0] || null;
  },

  async findById(id, exec = db) {
    const { rows } = await exec.query(`SELECT ${PROFILE_COLUMNS} FROM users u WHERE u.id = $1`, [id]);
    return rows[0] || null;
  },

  /** The signed-in user's own profile, which additionally includes their email. */
  async findSelf(id, exec = db) {
    const { rows } = await exec.query(`SELECT ${PROFILE_COLUMNS}, u.email FROM users u WHERE u.id = $1`, [id]);
    return rows[0] || null;
  },

  async lock(id, exec) {
    const { rows } = await exec.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [id]);
    return rows.length > 0;
  },

  async updateFields(id, fields, exec = db) {
    const columns = { name: 'name', headline: 'headline', bio: 'bio', interests: 'interests', experienceLevel: 'experience_level' };
    const sets = [];
    const params = [id];
    for (const [key, column] of Object.entries(columns)) {
      if (fields[key] === undefined) continue;
      params.push(fields[key]);
      sets.push(`${column} = $${params.length}`);
    }
    if (sets.length) await exec.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1`, params);
  },

  /** Replace the user's skills. `skills` is [{ skillId, level }]. */
  async replaceSkills(id, skills, exec = db) {
    await exec.query('DELETE FROM user_skills WHERE user_id = $1', [id]);
    if (!skills.length) return;
    await exec.query(
      `INSERT INTO user_skills (user_id, skill_id, level)
       SELECT $1, t.skill_id, t.level FROM unnest($2::int[], $3::int[]) AS t(skill_id, level)`,
      [id, skills.map((s) => s.skillId), skills.map((s) => s.level)],
    );
  },

  async replaceAvailability(id, slots, exec = db) {
    await exec.query('DELETE FROM availability WHERE user_id = $1', [id]);
    if (!slots.length) return;
    await exec.query(
      `INSERT INTO availability (user_id, day, slot)
       SELECT DISTINCT $1::uuid, t.day, t.slot FROM unnest($2::int[], $3::int[]) AS t(day, slot)`,
      [id, slots.map((s) => s.day), slots.map((s) => s.slot)],
    );
  },

  async search({ q, skill, limit, offset }, exec = db) {
    const where = [];
    const params = [];
    if (q) {
      params.push(`%${q}%`);
      where.push(`(u.name ILIKE $${params.length} OR u.headline ILIKE $${params.length})`);
    }
    if (skill) {
      params.push(skill);
      where.push(`EXISTS (SELECT 1 FROM user_skills us JOIN skills s ON s.id = us.skill_id
                          WHERE us.user_id = u.id AND lower(s.name) = lower($${params.length}))`);
    }
    params.push(limit + 1, offset);
    const { rows } = await exec.query(
      `SELECT ${PROFILE_COLUMNS} FROM users u
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY u.name, u.id LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return rows;
  },

  /**
   * Candidate pool for matching: everyone who has at least one of the wanted skills.
   * The skill index narrows the set in SQL; ranking happens in code on this small result.
   */
  /**
   * @param sharingSlotsWith optional { userId, weekendsOnly }: only people free in at least one slot
   *        that this user is also free in (the agent's "find people the team can meet" strategy).
   */
  async findCandidatesBySkills(skillNames, excludeIds, { minExperience = 1, alwaysInclude = [], limit = 100, sharingSlotsWith = null } = {}, exec = db) {
    // If more people match than the limit, keep those with the most matching skills, so the cut
    // never drops a stronger candidate in favour of a weaker one.
    const { rows } = await exec.query(
      `SELECT ${PROFILE_COLUMNS} FROM users u
       JOIN LATERAL (
         SELECT count(*) AS matched FROM user_skills us JOIN skills s ON s.id = us.skill_id
         WHERE us.user_id = u.id AND lower(s.name) = ANY($1::text[])
       ) m ON m.matched > 0
       WHERE u.id <> ALL($2::uuid[])
         -- The seniority filter is applied here, before the row limit, so it can never cut the
         -- people it is asking for. Pinned people are exempt.
         AND (u.experience_level >= $4 OR u.id = ANY($5::uuid[]))
         AND ($6::uuid IS NULL OR u.id = ANY($5::uuid[]) OR EXISTS (
               SELECT 1 FROM availability a JOIN availability r ON r.day = a.day AND r.slot = a.slot
               WHERE a.user_id = u.id AND r.user_id = $6 AND (NOT $7 OR a.day >= 5)))
       ORDER BY m.matched DESC, u.name, u.id LIMIT $3`,
      [skillNames.map((s) => s.toLowerCase()), excludeIds, limit, minExperience, alwaysInclude, sharingSlotsWith?.userId ?? null, Boolean(sharingSlotsWith?.weekendsOnly)],
    );
    return rows;
  },

  async saveDeviceToken(userId, token, exec = db) {
    await exec.query(
      `INSERT INTO device_tokens (token, user_id) VALUES ($1, $2)
       ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id`,
      [token, userId],
    );
  },

  async deleteDeviceToken(userId, token, exec = db) {
    await exec.query('DELETE FROM device_tokens WHERE token = $1 AND user_id = $2', [token, userId]);
  },

  async deviceTokensFor(userIds, exec = db) {
    if (!userIds.length) return [];
    const { rows } = await exec.query('SELECT token FROM device_tokens WHERE user_id = ANY($1::uuid[])', [userIds]);
    return rows.map((r) => r.token);
  },
};

export const skillsStore = {
  async all(exec = db) {
    const { rows } = await exec.query('SELECT id, name, category FROM skills ORDER BY category, name');
    return rows;
  },
};
