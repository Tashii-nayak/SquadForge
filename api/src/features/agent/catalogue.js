// Vocabulary the rule-based planner uses to turn a sentence into roles, without an LLM.

/**
 * Keywords are matched at the start of a word ("design" matches "designer", "ux" does not match
 * "linux"); keywords of three letters or fewer must match the whole word.
 */

/** keywords -> domain */
export const DOMAIN_KEYWORDS = [
  [['fintech', 'finance', 'payment', 'banking', 'upi', 'trading', 'budget'], 'fintech'],
  [['health', 'medical', 'medicine', 'fitness', 'wellness', 'doctor'], 'healthtech'],
  [['edtech', 'education', 'learning', 'course', 'tutor'], 'edtech'],
  [['climate', 'sustainab', 'energy', 'carbon'], 'climate'],
  [['game', 'gaming'], 'gaming'],
  [['social', 'community', 'chat app'], 'social'],
  [['ecommerce', 'e-commerce', 'shop', 'marketplace', 'retail'], 'ecommerce'],
  [['ai', 'machine learning', 'ml', 'llm', 'genai', 'chatbot'], 'ai'],
];

/** Role templates: trigger words, the role name, and its default skills (most important first). */
export const ROLE_TEMPLATES = [
  { category: 'Frontend', role: 'Frontend developer', triggers: ['frontend', 'front-end', 'front end', 'web dev', 'ui dev'], skills: ['React', 'TypeScript', 'HTML/CSS'] },
  { category: 'Backend', role: 'Backend developer', triggers: ['backend', 'back-end', 'back end', 'api', 'apis', 'server', 'database'], skills: ['Node.js', 'PostgreSQL', 'REST APIs'] },
  { category: 'Mobile', role: 'Mobile developer', triggers: ['mobile', 'android', 'ios', 'app dev'], skills: ['React Native', 'Flutter', 'Kotlin'] },
  { category: 'Data & AI', role: 'ML engineer', triggers: ['machine learning', 'ml', 'ai', 'data scien', 'llm'], skills: ['Python', 'Machine Learning', 'Data Analysis'] },
  { category: 'Design', role: 'Designer', triggers: ['design', 'ux', 'ui/ux', 'figma', 'prototyp'], skills: ['Figma', 'UI/UX Design', 'Prototyping'] },
  { category: 'Business', role: 'Pitch & business lead', triggers: ['pitch', 'presentation', 'presenter', 'business', 'marketing', 'storytell'], skills: ['Pitching', 'Public Speaking', 'Market Research'] },
  { category: 'DevOps', role: 'DevOps engineer', triggers: ['devops', 'cloud', 'deploy', 'infra'], skills: ['Docker', 'AWS', 'CI/CD'] },
];

export const DEFAULT_ROLES = ['Frontend', 'Backend', 'Design'];

export const MAX_ROLES = 5;
export const MAX_SKILLS_PER_ROLE = 3;
