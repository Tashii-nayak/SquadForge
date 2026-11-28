import { z } from 'zod';

export const pageQuery = {
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
};

/** Fetch limit + 1 rows to learn whether another page exists without a COUNT query. */
export function paged(rows, { page, limit }) {
  return { items: rows.slice(0, limit), page, hasMore: rows.length > limit };
}
