import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { db } from '../../db/index.js';

export const dashboardRouter = Router();
dashboardRouter.use(requireAuth);

dashboardRouter.get('/', async (req, res) => {
  const [counts, market, gaps, recentStudents] = await Promise.all([
    db.query(
      `SELECT
         (SELECT count(*)::int FROM users) AS students,
         (SELECT count(*)::int FROM projects WHERE status = 'open') AS "openProjects",
         (SELECT count(*)::int FROM team_members WHERE user_id = $1 AND status = 'active') AS "myTeams",
         (SELECT count(*)::int FROM team_members WHERE user_id = $1 AND status = 'invited') AS "pendingInvites",
         (SELECT count(*)::int FROM team_members tm JOIN teams t ON t.id = tm.team_id JOIN projects p ON p.id = t.project_id
            WHERE p.owner_id = $1 AND tm.status = 'requested') AS "requestsToReview"`,
      [req.userId],
    ),
    // Demand = open roles asking for the skill; supply = students who have it.
    db.query(
      `SELECT s.name,
              (SELECT count(*)::int FROM project_roles pr JOIN projects p ON p.id = pr.project_id
                 WHERE p.status = 'open' AND NOT pr.filled AND pr.skills @> ARRAY[s.name]) AS demand,
              (SELECT count(*)::int FROM user_skills us WHERE us.skill_id = s.id) AS supply
       FROM skills s ORDER BY demand DESC, supply DESC, s.name LIMIT 8`,
    ),
    // Team gap analysis: open roles on projects the user owns.
    db.query(
      `SELECT p.id AS "projectId", p.title, pr.role, pr.skills
       FROM projects p JOIN project_roles pr ON pr.project_id = p.id
       WHERE p.owner_id = $1 AND NOT pr.filled AND p.status <> 'closed'
       ORDER BY p.created_at DESC, pr.role LIMIT 12`,
      [req.userId],
    ),
    // Latest registered students with their skills
    db.query(
      `SELECT u.id,
              u.name,
              u.email,
              u.created_at AS "createdAt",
              COALESCE(
                ARRAY(
                  SELECT s.name
                  FROM user_skills us
                  JOIN skills s ON s.id = us.skill_id
                  WHERE us.user_id = u.id
                  ORDER BY s.name
                ),
                '{}'
              ) AS skills
       FROM users u
       ORDER BY u.created_at DESC
       LIMIT 10`,
    ),
  ]);

  res.json({
    counts: counts.rows[0],
    skillMarket: market.rows,
    teamGaps: gaps.rows,
    recentStudents: recentStudents.rows,
  });
});