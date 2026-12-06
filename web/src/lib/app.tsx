import { useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, type Meta, type Role } from './api';

interface AppState {
  meta: Meta;
  expert: string;
  setExpert: (e: string) => void;
  expertName: (id: string | null | undefined) => string;
  stageLabel: (s: string | null | undefined) => string;
  can: (...roles: Role[]) => boolean;
}

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp fora do AppProvider');
  return v;
}

export function useMeta() {
  return useQuery({ queryKey: ['meta'], queryFn: () => api.get<Meta>('/meta'), staleTime: 30_000, refetchInterval: 60_000, retry: false });
}

export function AppProvider({ meta, children }: { meta: Meta; children: ReactNode }) {
  const [expert, setExpertState] = useState<string>(() => localStorage.getItem('crm.expert') ?? meta.user.expertId ?? 'all');
  const valid = expert === 'all' || meta.experts.some((e) => e.id === expert);
  const setExpert = useCallback((e: string) => {
    localStorage.setItem('crm.expert', e);
    setExpertState(e);
  }, []);
  const value = useMemo<AppState>(
    () => ({
      meta,
      expert: valid ? expert : 'all',
      setExpert,
      expertName: (id) => meta.experts.find((e) => e.id === id)?.name ?? id ?? '',
      stageLabel: (s) => (s ? (meta.stages[s]?.label ?? s) : ''),
      can: (...roles) => roles.includes(meta.user.role),
    }),
    [meta, expert, valid, setExpert],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Atualiza a lista quando a aba volta ao foco depois de muito tempo parada. */
export function useRefreshOnFocus() {
  const qc = useQueryClient();
  useEffect(() => {
    let hiddenAt = 0;
    const h = () => {
      if (document.hidden) hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > 60_000) void qc.invalidateQueries();
    };
    document.addEventListener('visibilitychange', h);
    return () => document.removeEventListener('visibilitychange', h);
  }, [qc]);
}
