import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { User } from '@shareit/shared';
import { api, ApiError } from './api.ts';

export function useUser() {
  const queryClient = useQueryClient();

  const query = useQuery<User | null>({
    queryKey: ['auth', 'me'],
    queryFn: async () => {
      try {
        return await api<User>('/api/auth/me');
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          return null;
        }
        throw err;
      }
    },
    retry: false,
    staleTime: 60_000,
  });

  async function setUser(user: User | null) {
    queryClient.setQueryData(['auth', 'me'], user);
  }

  async function logout() {
    await api('/api/auth/logout', { method: 'POST' });
    queryClient.setQueryData(['auth', 'me'], null);
    queryClient.removeQueries({ queryKey: ['transfers'] });
    queryClient.removeQueries({ queryKey: ['downloads'] });
    queryClient.removeQueries({ queryKey: ['analytics'] });
  }

  return {
    user: query.data ?? null,
    isLoading: query.isLoading,
    setUser,
    logout,
  };
}
