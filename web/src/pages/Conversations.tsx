import { useQuery } from '@tanstack/react-query';
import { MessagesSquare, Search } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { LeadPanel, stageTone } from '../components/LeadPanel';
import { Badge, clsx, Empty, ErrorBox, Input, Spinner } from '../components/ui';
import { api, type LeadCard } from '../lib/api';
import { useApp } from '../lib/app';
import { initials, shortWhen } from '../lib/format';

const FILTERS = [
  { value: 'all', label: 'Todas' },
  { value: 'waiting', label: 'Esperando' },
  { value: 'unread', label: 'Não lidas' },
  { value: 'hot', label: 'Quentes' },
  { value: 'mine', label: 'Minhas' },
];

export function ConversationsPage() {
  const { expert, stageLabel, expertName } = useApp();
  const { leadId } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const filter = params.get('filtro') ?? 'all';
  const [search, setSearch] = useState('');
  const q = useDeferredValue(search);
  const list = useQuery({
    queryKey: ['conversations', expert, filter, q],
    queryFn: () => api.get<{ leads: LeadCard[] }>(`/conversations?expert=${expert}&filter=${filter}&q=${encodeURIComponent(q)}`),
    refetchInterval: 5_000,
  });
  const open = (id: string) => navigate(`/conversas/${id}${filter !== 'all' ? `?filtro=${filter}` : ''}`);

  return (
    <div className="flex h-full min-h-0">
      <section aria-label="Conversas" className={clsx('flex min-h-0 w-full flex-col border-r border-line bg-card lg:w-96 lg:shrink-0', leadId && 'hidden lg:flex')}>
        <div className="flex flex-col gap-2 border-b border-line p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle-fg" aria-hidden />
            <Input aria-label="Buscar conversa" placeholder="Buscar por nome ou número" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
          </div>
          <div className="scroll-thin -mx-1 flex gap-1 overflow-x-auto px-1">
            {FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                onClick={() => setParams(f.value === 'all' ? {} : { filtro: f.value })}
                className={clsx(
                  'rounded-full border px-3 py-1 text-xs font-semibold whitespace-nowrap transition-colors',
                  filter === f.value ? 'border-primary bg-primary text-white' : 'border-line text-muted-fg hover:bg-muted',
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
          {list.isLoading && <Spinner />}
          {list.error && (
            <div className="p-3">
              <ErrorBox error={list.error} />
            </div>
          )}
          {list.data && list.data.leads.length === 0 && <Empty icon={<MessagesSquare className="size-8" />} title="Nenhuma conversa aqui" />}
          <ul>
            {list.data?.leads.map((l) => (
              <li key={l.id}>
                <button
                  type="button"
                  onClick={() => open(l.id)}
                  className={clsx('flex w-full items-start gap-3 border-b border-line px-3 py-2.5 text-left transition-colors hover:bg-muted/60', leadId === l.id && 'bg-primary-soft')}
                >
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-bold text-muted-fg" aria-hidden>
                    {initials(l.name)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className={clsx('truncate text-sm', l.unread > 0 ? 'font-bold' : 'font-semibold')}>{l.name}</p>
                      <span className={clsx('shrink-0 text-[11px] tabular-nums', l.unread > 0 ? 'font-bold text-primary' : 'text-subtle-fg')}>{shortWhen(l.lastMessageAt)}</span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <p className={clsx('truncate text-xs', l.unread > 0 ? 'text-fg' : 'text-muted-fg')}>
                        {l.lastMessageDir === 'out' && 'Você: '}
                        {l.lastMessagePreview}
                      </p>
                      {l.unread > 0 && <span className="shrink-0 rounded-full bg-primary px-1.5 text-[11px] font-bold text-white tabular-nums">{l.unread}</span>}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      <Badge tone={stageTone(l.stage)}>{stageLabel(l.stage)}</Badge>
                      {expert === 'all' && <Badge>{expertName(l.expertId)}</Badge>}
                    </div>
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </div>
      </section>
      <section aria-label="Conversa aberta" className={clsx('min-h-0 min-w-0 flex-1', !leadId && 'hidden lg:block')}>
        {leadId ? (
          <LeadPanel key={leadId} leadId={leadId} onBack={() => navigate(`/conversas${filter !== 'all' ? `?filtro=${filter}` : ''}`)} />
        ) : (
          <Empty icon={<MessagesSquare className="size-10" />} title="Escolha uma conversa">
            As conversas dos dois números chegam aqui em tempo real, com áudio transcrito.
          </Empty>
        )}
      </section>
    </div>
  );
}
