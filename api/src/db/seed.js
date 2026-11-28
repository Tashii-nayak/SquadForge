// Demo data: 30 skills, 60 students, 15 projects. Deterministic (seeded random), so every reset
// gives the same people and the demo query always returns the same matches.
//   npm run seed            reset and load
// Every seeded account uses the password in DEMO_PASSWORD.
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import bcrypt from 'bcryptjs';
import { config } from '../config.js';
import { getDb, closeDb, transaction } from './index.js';
import { migrate } from './migrate.js';
import { usersStore } from '../features/users/store.js';
import { createProjectWithTeam } from '../features/projects/commands.js';

export const DEMO_PASSWORD = 'demo1234';
export const DEMO_EMAIL = 'demo@quorum.test';

const SKILLS = {
  Frontend: ['React', 'TypeScript', 'JavaScript', 'HTML/CSS', 'Next.js', 'Vue'],
  Backend: ['Node.js', 'Express', 'PostgreSQL', 'Python', 'Java', 'REST APIs', 'MongoDB'],
  Mobile: ['React Native', 'Flutter', 'Kotlin'],
  'Data & AI': ['Machine Learning', 'Data Analysis', 'SQL', 'LLM Apps'],
  Design: ['Figma', 'UI/UX Design', 'Prototyping'],
  Business: ['Pitching', 'Public Speaking', 'Market Research', 'Product Management'],
  DevOps: ['Docker', 'AWS', 'CI/CD'],
};

const FIRST = ['Aarav', 'Riya', 'Kabir', 'Ananya', 'Vivaan', 'Diya', 'Arjun', 'Meera', 'Rohan', 'Ishita', 'Aditya', 'Sneha',
  'Karthik', 'Priya', 'Dev', 'Tanvi', 'Nikhil', 'Pooja', 'Siddharth', 'Kavya', 'Rahul', 'Neha', 'Varun', 'Shreya', 'Aman',
  'Nandini', 'Yash', 'Aditi', 'Harsh', 'Simran', 'Manav', 'Zoya', 'Tarun', 'Lavanya', 'Farhan', 'Gauri', 'Pranav', 'Sara',
  'Ritvik', 'Mira', 'Kunal', 'Anika', 'Sahil', 'Trisha', 'Omkar', 'Jiya', 'Abhay', 'Naina', 'Rishi', 'Esha', 'Tejas',
  'Mahima', 'Vikram', 'Sanya', 'Arnav', 'Pallavi', 'Ishaan', 'Rhea', 'Dhruv', 'Kiara'];
const LAST = ['Sharma', 'Verma', 'Iyer', 'Nair', 'Patel', 'Reddy', 'Gupta', 'Menon', 'Khan', 'Das', 'Joshi', 'Rao', 'Singh',
  'Mehta', 'Bose', 'Kulkarni', 'Pillai', 'Chopra', 'Fernandes', 'Banerjee'];

// Each student gets a track, which decides most of their skills. Tracks cycle so the pool is balanced.
const TRACKS = [
  { name: 'Frontend developer', primary: 'Frontend', secondary: ['Design', 'Backend'] },
  { name: 'Backend developer', primary: 'Backend', secondary: ['DevOps', 'Data & AI'] },
  { name: 'Full-stack developer', primary: 'Frontend', secondary: ['Backend', 'Backend'] },
  { name: 'Product designer', primary: 'Design', secondary: ['Frontend', 'Business'] },
  { name: 'ML engineer', primary: 'Data & AI', secondary: ['Backend', 'Backend'] },
  { name: 'Business & pitch lead', primary: 'Business', secondary: ['Design', 'Data & AI'] },
  { name: 'Mobile developer', primary: 'Mobile', secondary: ['Frontend', 'Backend'] },
  { name: 'DevOps engineer', primary: 'DevOps', secondary: ['Backend', 'Backend'] },
];
const DOMAINS = ['fintech', 'healthtech', 'edtech', 'ai', 'climate', 'gaming', 'social', 'ecommerce'];
const YEARS = ['2nd year', '3rd year', 'Final year'];
const COLLEGES = ['CSE', 'IT', 'ECE', 'Design', 'MBA'];

const PROJECTS = [
  ['PocketLedger: expense splitting for hostel roommates', 'fintech', 'Track shared expenses and settle up over UPI with one tap.', [['Frontend developer', ['React', 'TypeScript']], ['Backend developer', ['Node.js', 'PostgreSQL']], ['Pitch & business lead', ['Pitching', 'Market Research']]]],
  ['MediMinder: medicine reminders for grandparents', 'healthtech', 'Simple reminders with a caregiver view for missed doses.', [['Mobile developer', ['React Native', 'Flutter']], ['Designer', ['Figma', 'UI/UX Design']]]],
  ['StudyBuddy: AI flashcards from lecture notes', 'edtech', 'Upload notes, get spaced-repetition flashcards and quizzes.', [['ML engineer', ['LLM Apps', 'Python']], ['Frontend developer', ['React', 'Next.js']]]],
  ['GreenRoute: low-carbon commute planner', 'climate', 'Compare the carbon cost of routes across bus, metro and bike.', [['Backend developer', ['Python', 'REST APIs']], ['Designer', ['Figma', 'Prototyping']], ['Frontend developer', ['React', 'HTML/CSS']]]],
  ['CampusCart: second-hand marketplace for students', 'ecommerce', 'Buy and sell books, cycles and furniture within campus.', [['Backend developer', ['Node.js', 'MongoDB']], ['Mobile developer', ['Flutter', 'Kotlin']]]],
  ['ClubHub: one feed for every college club', 'social', 'Events, sign-ups and announcements from all clubs in one place.', [['Frontend developer', ['Vue', 'JavaScript']], ['DevOps engineer', ['Docker', 'AWS']]]],
  ['QuizArena: live multiplayer quiz battles', 'gaming', 'Real-time quiz rooms with leaderboards for fest events.', [['Backend developer', ['Node.js', 'Express']], ['Designer', ['UI/UX Design', 'Figma']]]],
  ['LoanLens: plain-language loan comparison', 'fintech', 'Explain education loan offers in simple terms and compare total cost.', [['ML engineer', ['Data Analysis', 'Python']], ['Pitch & business lead', ['Pitching', 'Product Management']]]],
  ['SymptomSnap: triage helper for campus clinic', 'healthtech', 'Collect symptoms before a visit to cut waiting time.', [['Frontend developer', ['React', 'TypeScript']], ['Backend developer', ['Java', 'PostgreSQL']]]],
  ['ResumeRadar: AI feedback on student resumes', 'ai', 'Instant, specific feedback on resumes against a job description.', [['ML engineer', ['LLM Apps', 'Machine Learning']], ['Frontend developer', ['Next.js', 'TypeScript']], ['Pitch & business lead', ['Public Speaking', 'Pitching']]]],
  ['MessMate: mess menu ratings and food waste tracker', 'climate', 'Rate meals and help the mess plan quantities to cut waste.', [['Mobile developer', ['React Native']], ['ML engineer', ['Data Analysis', 'SQL']]]],
  ['SkillSwap: peer tutoring exchange', 'edtech', 'Trade an hour of teaching for an hour of learning.', [['Backend developer', ['Express', 'PostgreSQL']], ['Designer', ['Prototyping', 'Figma']]]],
  ['FestPay: cashless stalls for college fests', 'fintech', 'QR payments and live sales dashboards for fest stalls.', [['Backend developer', ['Node.js', 'REST APIs']], ['DevOps engineer', ['AWS', 'CI/CD']], ['Frontend developer', ['React', 'JavaScript']]]],
  ['LabSlot: booking system for shared lab equipment', 'general', 'Reserve lab machines and see live availability.', [['Frontend developer', ['Vue', 'HTML/CSS']], ['Backend developer', ['Python', 'SQL']]]],
  ['VoiceNotes: lecture summaries from audio', 'ai', 'Record a lecture, get a summary and action items.', [['ML engineer', ['Machine Learning', 'LLM Apps']], ['Mobile developer', ['Kotlin', 'React Native']]]],
];

/** Small seeded generator (mulberry32) so the data is identical on every run. */
function random(seed) {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildStudents() {
  const rand = random(42);
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const sample = (list, n) => [...list].sort(() => rand() - 0.5).slice(0, n);

  return FIRST.map((first, i) => {
    const track = TRACKS[i % TRACKS.length];
    const primary = sample(SKILLS[track.primary], Math.min(SKILLS[track.primary].length, 2 + Math.floor(rand() * 2)));
    const secondary = [...new Set(track.secondary)].flatMap((c) => sample(SKILLS[c], 1));
    const skills = [...new Set([...primary, ...secondary])].map((name) => ({ name, level: primary.includes(name) ? 3 + Math.floor(rand() * 3) : 2 + Math.floor(rand() * 2) }));
    const availability = [];
    for (let day = 0; day < 7; day += 1) for (let slot = 0; slot < 3; slot += 1) if (rand() < (day >= 5 ? 0.6 : 0.3)) availability.push({ day, slot });
    const interests = sample(DOMAINS, 2 + Math.floor(rand() * 2));
    const name = `${first} ${LAST[(i * 7) % LAST.length]}`;
    return {
      name,
      email: `${first.toLowerCase()}@quorum.test`,
      headline: `${track.name} · ${pick(YEARS)} ${pick(COLLEGES)}`,
      bio: `${pick(['Loves shipping small things fast.', 'Hackathon regular.', 'Looking for a first hackathon team.', 'Enjoys turning ideas into demos.'])} Mostly works with ${primary.slice(0, 2).join(' and ')}.`,
      experienceLevel: 1 + Math.floor(rand() * 5),
      interests,
      skills,
      availability,
    };
  });
}

export async function seed() {
  const database = await getDb();
  await migrate();
  await database.exec(`TRUNCATE graph_writes, graph_checkpoints, device_tokens, notifications, events, messages, agent_steps, agent_threads, agent_proposals, team_members, teams,
    project_roles, projects, availability, user_skills, skills, users RESTART IDENTITY CASCADE`);

  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const students = buildStudents();

  // The account used in the demo: a team lead with a clear weekend schedule, looking for teammates.
  const demo = {
    name: 'Demo Student',
    email: DEMO_EMAIL,
    headline: 'Team lead · Final year CSE',
    bio: 'Building something in fintech for the next hackathon and looking for a team.',
    experienceLevel: 3,
    interests: ['fintech', 'ai'],
    skills: [{ name: 'Product Management', level: 4 }, { name: 'Python', level: 3 }, { name: 'SQL', level: 3 }],
    availability: [{ day: 4, slot: 2 }, { day: 5, slot: 0 }, { day: 5, slot: 1 }, { day: 5, slot: 2 }, { day: 6, slot: 0 }, { day: 6, slot: 1 }],
  };

  await transaction(async (tx) => {
    for (const [category, names] of Object.entries(SKILLS)) {
      for (const name of names) await tx.query('INSERT INTO skills (name, category) VALUES ($1, $2)', [name, category]);
    }
    const skillIds = new Map((await tx.query('SELECT id, name FROM skills')).rows.map((r) => [r.name, r.id]));

    const ids = [];
    for (const s of [demo, ...students]) {
      const id = await usersStore.create({ name: s.name, email: s.email, passwordHash }, tx);
      await usersStore.updateFields(id, s, tx);
      await usersStore.replaceSkills(id, s.skills.map((k) => ({ skillId: skillIds.get(k.name), level: k.level })), tx);
      await usersStore.replaceAvailability(id, s.availability, tx);
      ids.push(id);
    }

    // Projects are owned by seeded students (not the demo user), created oldest first.
    for (let i = PROJECTS.length - 1; i >= 0; i -= 1) {
      const [title, domain, description, roles] = PROJECTS[i];
      const { projectId } = await createProjectWithTeam(tx, {
        ownerId: ids[1 + ((i * 4) % students.length)],
        title, domain, description,
        teamSize: roles.length + 2,
        roles: roles.map(([role, skills]) => ({ role, skills })),
      });
      await tx.query("UPDATE projects SET created_at = now() - ($2 * interval '3 hours') WHERE id = $1", [projectId, i]);
    }
  });

  return { skills: Object.values(SKILLS).flat().length, students: students.length + 1, projects: PROJECTS.length };
}

/**
 * The embedded database belongs to whichever process opened it. If the API is already running on
 * it, ask that process to reseed instead of opening the same files from here.
 * @returns the counts, or null when no local API is running (then this process seeds directly).
 */
async function reseedRunningApi() {
  if (config.databaseUrl) return null;
  const { devTokenPath } = await import('../dev.js');
  if (!existsSync(devTokenPath())) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${config.port}/dev/reseed`, {
      method: 'POST',
      headers: { 'x-dev-token': readFileSync(devTokenPath(), 'utf8') },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return null; // some other server on this port, or a stale token: seed directly
    console.log('The API is running, so it reseeded itself.');
    return await res.json();
  } catch {
    return null; // nothing listening
  }
}

// Run directly (`node src/db/...`)? Compared as URLs so it also works with Windows paths.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (config.env === 'production' && !process.argv.includes('--force')) {
    console.error('Refusing to reset a production database. Pass --force if you really mean it.');
    process.exit(1);
  }
  const counts = (await reseedRunningApi()) ?? (await seed());
  console.log(`Seeded ${counts.skills} skills, ${counts.students} students, ${counts.projects} projects.`);
  console.log(`Sign in with ${DEMO_EMAIL} / ${DEMO_PASSWORD} (every seeded account uses this password).`);
  await closeDb();
}
