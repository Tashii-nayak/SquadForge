import { z } from 'zod';
import { existsSync } from 'node:fs';

// Load .env for local development. In production the host injects real environment variables.
if (existsSync('.env')) process.loadEnvFile('.env');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4100),
  // Empty = embedded Postgres stored in PGLITE_DIR (zero-install local dev).
  DATABASE_URL: z.string().optional(),
  PGLITE_DIR: z.string().default('./.data/pg'),
  JWT_SECRET: z.string().min(16).default('dev-only-secret-change-me-please'),
  JWT_EXPIRES_IN: z.string().default('7d'),
  // Comma-separated list of allowed browser origins. "*" allows any (development only).
  CORS_ORIGINS: z.string().default('*'),
  // Which model the concierge uses. "auto": Claude if its key is set, else Gemini if its key is set,
  // else none. With no model the concierge still works, on rules.
  LLM_PROVIDER: z.enum(['auto', 'anthropic', 'gemini', 'none']).default('auto'),
  ANTHROPIC_API_KEY: z.string().optional(),
  LLM_MODEL: z.string().default('claude-opus-5-5'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-3.8-flash'),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(20000),
  AGENT_RUNS_PER_MINUTE: z.coerce.number().int().positive().default(6),
  PUSH_ENABLED: z.enum(['true', 'false']).default('true'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:');
  for (const issue of parsed.error.issues) console.error(`  ${issue.path.join('.')}: ${issue.message}`);
  process.exit(1);
}

const env = parsed.data;
if (env.NODE_ENV === 'production') {
  const problems = [];
  if (env.JWT_SECRET.startsWith('dev-only')) problems.push('JWT_SECRET must be set');
  if (!env.DATABASE_URL) problems.push('DATABASE_URL must be set');
  if (env.CORS_ORIGINS === '*') problems.push('CORS_ORIGINS must list the web app origin');
  if (problems.length) {
    console.error(`Refusing to start in production: ${problems.join('; ')}`);
    process.exit(1);
  }
}

export const config = Object.freeze({
  env: env.NODE_ENV,
  port: env.PORT,
  databaseUrl: env.DATABASE_URL || null,
  pgliteDir: env.PGLITE_DIR,
  jwt: { secret: env.JWT_SECRET, expiresIn: env.JWT_EXPIRES_IN },
  corsOrigins: env.CORS_ORIGINS === '*' ? '*' : env.CORS_ORIGINS.split(',').map((s) => s.trim()),
  llm: {
    provider: env.LLM_PROVIDER,
    anthropicKey: env.ANTHROPIC_API_KEY || null,
    model: env.LLM_MODEL,
    geminiKey: env.GEMINI_API_KEY || null,
    geminiModel: env.GEMINI_MODEL,
    timeoutMs: env.LLM_TIMEOUT_MS,
  },
  agentRunsPerMinute: env.AGENT_RUNS_PER_MINUTE,
  pushEnabled: env.PUSH_ENABLED === 'true',
});
