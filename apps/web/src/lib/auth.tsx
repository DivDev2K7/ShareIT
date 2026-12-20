import { startTransition } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { User } from '@shareit/shared';
import { api, ApiError } from './api.ts';
import { useOptionalPendingUpload } from './pendingUpload.tsx';

let loggingOutFlag = false;

export function isLoggingOut(): boolean {
  return loggingOutFlag;
}

export function useUser() {
  const queryClient = useQueryClient();
  const pendingUpload = useOptionalPendingUpload();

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

  async function logout(onAfterApi?: () => void) {
    loggingOutFlag = true;
    try {
      pendingUpload?.resetUpload();
      await api('/api/auth/logout', { method: 'POST' });
      queryClient.setQueryData(['auth', 'me'], null);
      queryClient.removeQueries({ queryKey: ['transfers'] });
      queryClient.removeQueries({ queryKey: ['downloads'] });
      queryClient.removeQueries({ queryKey: ['analytics'] });
      onAfterApi?.();
    } finally {
      setTimeout(() => {
        loggingOutFlag = false;
      }, 0);
    }
  }

  return {
    user: query.data ?? null,
    isLoading: query.isLoading,
    setUser,
    logout,
  };
}
