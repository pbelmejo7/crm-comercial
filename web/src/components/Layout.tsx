import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  Bot,
  ChartColumn,
  CheckCheck,
  LayoutDashboard,
  LogOut,
  Menu,
  MessagesSquare,
  Repeat,
  Settings,
  Smartphone,
  SquareKanban,
  Users,
  UserSearch,
  Workflow,
  X,
  Flame,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router';
import { api, type Role } from '../lib/api';
import { useApp, useRefreshOnFocus } from '../lib/app';
import { clsx, Segmented } from './ui';

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
  roles?: Role[];
  badge?: 'approvals' | 'alerts' | 'waiting';
}

const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: 'Comercial',
    items: [
      { to: '/', label: 'Painel', icon: <LayoutDashboard className="size-4" /> },
      { to: '/quadro', label: 'Quadro', icon: <SquareKanban className="size-4" /> },
      { to: '/conversas', label: 'Conversas', icon: <MessagesSquare className="size-4" />, badge: 'waiting' },
      { to: '/fila', label: 'Fila da Cibelly', icon: <Flame className="size-4" /> },
      { to: '/leads', label: 'Leads', icon: <UserSearch className="size-4" /> },
    ],
  },
  {
    group: 'Automação',
    items: [
      { to: '/aprovacao', label: 'Aprovação', icon: <CheckCheck className="size-4" />, badge: 'approvals' },
      { to: '/fluxos', label: 'Fluxos', icon: <Workflow className="size-4" /> },
      { to: '/reativacao', label: 'Reativação', icon: <Repeat className="size-4" /> },
      { to: '/agentes', label: 'Agentes', icon: <Bot className="size-4" /> },
    ],
  },
  {
    group: 'Gestão',
    items: [
      { to: '/relatorios', label: 'Relatórios', icon: <ChartColumn className="size-4" /> },
      { to: '/alertas', label: 'Alertas', icon: <Bell className="size-4" />, badge: 'alerts' },
      { to: '/chips', label: 'Chips', icon: <Smartphone className="size-4" /> },
      { to: '/equipe', label: 'Equipe', icon: <Users className="size-4" />, roles: ['admin', 'dono'] },
      { to: '/configuracoes', label: 'Configurações', icon: <Settings className="size-4" /> },
    ],
  },
];

interface Counts {
  pending: { approvals: number; unread: number; waiting: number };
  alerts: { open: number; critical: number };
  sendMode: string;
  worker: { alive: boolean; lastBeat: string | null };
}

function useCounts(expert: string) {
  return useQuery({
    queryKey: ['dashboard', expert],
    queryFn: () => api.get<Counts & Record<string, unknown>>(`/dashboard?expert=${expert}`),
    refetchInterval: 20_000,
  });
}

function SendModeBanner({ mode, approvals, workerAlive }: { mode: string; approvals: number; workerAlive: boolean | null }) {
  if (workerAlive === false) {
    return (
      <div role="alert" className="bg-danger px-4 py-2 text-center text-sm font-semibold text-white">
        O worker (orquestrador) não dá sinal há mais de 1 minuto: nada está sendo agendado nem enviado.
      </div>
    );
  }
  if (mode === 'off') {
    return (
      <div className="border-b border-amber-200 bg-warn-soft px-4 py-2 text-center text-sm text-warn">
        <strong>Envios desligados.</strong> O CRM recebe e organiza as conversas, mas nenhum fluxo sai para os leads.{' '}
        <NavLink to="/configuracoes" className="font-semibold underline underline-offset-2">
          Mudar
        </NavLink>
      </div>
    );
  }
  if (mode === 'approval') {
    return (
      <div className="border-b border-blue-200 bg-primary-soft px-4 py-2 text-center text-sm text-primary-hover">
        <strong>Modo aprovação.</strong> Cada fluxo espera um OK antes de sair.{' '}
        {approvals > 0 && (
          <NavLink to="/aprovacao" className="font-semibold underline underline-offset-2">
            {approvals} esperando
          </NavLink>
        )}
      </div>
    );
  }
  return null;
}

export function Layout() {
  useRefreshOnFocus();
  const { meta, expert, setExpert, can } = useApp();
  const [open, setOpen] = useState(false);
  const counts = useCounts(expert);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const badge = (k?: NavItem['badge']) => {
    if (!k || !counts.data) return 0;
    if (k === 'approvals') return counts.data.pending.approvals;
    if (k === 'alerts') return counts.data.alerts.open;
    return counts.data.pending.waiting;
  };

  async function logout() {
    await api.post('/auth/logout').catch(() => {});
    qc.clear();
    navigate('/login');
  }

  const nav = (
    <nav className="flex flex-col gap-4 px-2 py-3" aria-label="Menu principal">
      {NAV.map((g) => (
        <div key={g.group}>
          <p className="px-2 pb-1 text-[11px] font-bold tracking-wider text-slate-400 uppercase">{g.group}</p>
          <ul className="flex flex-col gap-0.5">
            {g.items
              .filter((i) => !i.roles || can(...i.roles))
              .map((i) => {
                const n = badge(i.badge);
                return (
                  <li key={i.to}>
                    <NavLink
                      to={i.to}
                      end={i.to === '/'}
                      onClick={() => setOpen(false)}
                      className={({ isActive }) =>
                        clsx(
                          'flex h-9 items-center gap-2.5 rounded-lg px-2 text-sm font-medium transition-colors',
                          isActive ? 'bg-white/10 text-white' : 'text-slate-300 hover:bg-white/5 hover:text-white',
                        )
                      }
                    >
                      {i.icon}
                      <span className="flex-1">{i.label}</span>
                      {n > 0 && (
                        <span className={clsx('rounded-full px-1.5 text-[11px] font-bold tabular-nums', i.badge === 'alerts' && counts.data?.alerts.critical ? 'bg-danger text-white' : 'bg-primary text-white')}>
                          {n > 99 ? '99+' : n}
                        </span>
                      )}
                    </NavLink>
                  </li>
                );
              })}
          </ul>
        </div>
      ))}
    </nav>
  );

  const expertOptions = [{ value: 'all', label: 'Juntos' }, ...meta.experts.map((e) => ({ value: e.id, label: e.name }))];

  return (
    <div className="flex h-dvh overflow-hidden">
      <aside className="hidden w-56 shrink-0 flex-col bg-slate-900 lg:flex">
        <div className="flex h-14 items-center gap-2 px-4">
          <img src="/favicon.svg" alt="" className="size-7" />
          <span className="text-sm font-bold text-white">CRM Comercial</span>
        </div>
        <div className="scroll-thin flex-1 overflow-y-auto">{nav}</div>
        <div className="border-t border-white/10 p-3">
          <p className="truncate text-sm font-semibold text-white">{meta.user.name}</p>
          <button type="button" onClick={logout} className="mt-1 flex items-center gap-1.5 text-xs text-slate-400 hover:text-white">
            <LogOut className="size-3.5" /> Sair
          </button>
        </div>
      </aside>

      {open && (
        <div className="fixed inset-0 z-40 bg-slate-900/50 lg:hidden" onClick={() => setOpen(false)}>
          <aside className="flex h-full w-64 flex-col bg-slate-900" onClick={(e) => e.stopPropagation()}>
            <div className="flex h-14 items-center justify-between px-4">
              <span className="text-sm font-bold text-white">CRM Comercial</span>
              <button type="button" aria-label="Fechar menu" onClick={() => setOpen(false)} className="text-slate-300">
                <X className="size-5" />
              </button>
            </div>
            <div className="scroll-thin flex-1 overflow-y-auto">{nav}</div>
            <div className="border-t border-white/10 p-3">
              <button type="button" onClick={logout} className="flex items-center gap-1.5 text-sm text-slate-300">
                <LogOut className="size-4" /> Sair ({meta.user.name})
              </button>
            </div>
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <SendModeBanner mode={counts.data?.sendMode ?? meta.sendMode} approvals={counts.data?.pending.approvals ?? 0} workerAlive={counts.data ? counts.data.worker.alive : null} />
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-card px-3 sm:px-4">
          <button type="button" aria-label="Abrir menu" onClick={() => setOpen(true)} className="rounded-lg p-2 text-muted-fg hover:bg-muted lg:hidden">
            <Menu className="size-5" />
          </button>
          <Segmented label="Expert" value={expert} onChange={setExpert} options={expertOptions} size="sm" />
          <div className="flex-1" />
          {counts.data && counts.data.alerts.critical > 0 && (
            <NavLink to="/alertas" className="flex items-center gap-1.5 rounded-lg bg-danger-soft px-2.5 py-1.5 text-xs font-semibold text-danger">
              <Bell className="size-3.5" /> {counts.data.alerts.critical} crítico{counts.data.alerts.critical > 1 ? 's' : ''}
            </NavLink>
          )}
        </header>
        <main className="scroll-thin min-h-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
