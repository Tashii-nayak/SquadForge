import { badRequest } from '../lib/errors.js';

/**
 * Validate one part of the request against a zod schema and replace it with the parsed value,
 * so handlers only ever see data of the expected shape.
 */
export const validate = (schema, source = 'body') => (req, _res, next) => {
  const result = schema.safeParse(req[source] ?? {});
  if (!result.success) {
    const details = result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
    return next(badRequest('Invalid request', details));
  }
  // req.query is a read-only getter in Express 5, so parsed values live on req.valid.
  req.valid = { ...(req.valid || {}), [source]: result.data };
  next();
};
