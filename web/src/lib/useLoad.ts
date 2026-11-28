import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from './api';
import { useLive } from './live';

/** Polling interval used only while the live connection is down. */
const FALLBACK_POLL_MS = 20_000;

/**
 * Read one API resource through the shared query cache, keyed by its path.
 * The cache is refreshed by server events (see live.tsx), so a screen updates when something
 * changes elsewhere. If the live connection is down, it falls back to polling.
 */
export function useLoad<T>(path: string | null) {
  const { connected } = useLive();
  const client = useQueryClient();
  const query = useQuery<T>({
    queryKey: [path],
    queryFn: ({ signal }) => api<T>(path!, { signal }),
    enabled: path !== null,
    refetchInterval: connected ? false : FALLBACK_POLL_MS,
  });

  const reload = useCallback(() => {
    query.refetch();
  }, [query]);
  const setData = useCallback((data: T) => client.setQueryData([path], data), [client, path]);

  return {
    data: query.data ?? null,
    error: query.error && !query.data ? errorMessage(query.error) : null,
    loading: path !== null && query.isPending,
    reload,
    setData,
  };
}
