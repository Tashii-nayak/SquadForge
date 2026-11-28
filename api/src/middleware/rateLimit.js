import { rateLimit, ipKeyGenerator } from 'express-rate-limit';
import { config } from '../config.js';

const body = (message) => ({ error: { code: 'rate_limited', message } });
const skip = () => config.env === 'test';

/**
 * Slows down password guessing. Keyed by IP + email: a whole campus behind one Wi-Fi shares an IP,
 * so IP alone would lock everyone out; email alone would let anyone lock out a known account.
 */
export const authLimiter = rateLimit({
  windowMs: 60_000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${String(req.body?.email || '').toLowerCase().slice(0, 200)}`,
  message: body('Too many attempts, try again in a minute'),
  skip,
});

/** Caps LLM spend per user. Runs after requireAuth, so it is keyed by user id. */
export const agentLimiter = rateLimit({
  windowMs: 60_000,
  limit: config.agentRunsPerMinute,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.userId,
  message: body('The concierge is busy, try again in a minute'),
  skip,
});

/** Caps how fast one account can message or send join requests (each one notifies another person). */
export const outreachLimiter = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.userId,
  message: body('You are sending a lot of messages, try again in a minute'),
  skip,
});
