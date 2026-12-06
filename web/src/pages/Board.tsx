import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { LeadCardView } from '../components/LeadCard';
import { LeadDrawer } from '../components/LeadPanel';
import { ErrorBox, Segmented, Spinner } from '../components/ui';
import { api, type LeadCard } from '../lib/api';
import { useApp } from '../lib/app';
import { num } from '../lib/format';

interface Column {
  stage: string;
  label: string;
  count: number;
  leads: LeadCard[];
}

const HELP: Record<string, string> = {
  novo: 'Acabou de chegar. O 00 (áudio + link) sai 3min30 depois.',
  atendimento: 'Janela quente de 2h. Depois vira E1/E2 e entra no D0.',
  cibelly: 'Atendimento humano. Sai da automação até ser devolvido.',
  conversa: 'Respondeu: cadência pausada. Parado 24h, volta ao toque.',
  encerrado: 'Base. Entra em reativação depois de 5 dias.',
};

export function BoardPage() {
  const { meta, expert } = useApp();
  const [params, setParams] = useSearchParams();
  const board = params.get('board') ?? 'entrada';
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['board', board, expert],
    queryFn: () => api.get<{ columns: Column[] }>(`/board?board=${board}&expert=${expert}`),
    refetchInterval: 15_000,
  });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4 sm:px-6">
        <h1 className="text-xl font-bold tracking-tight">Quadro</h1>
        <Segmented
          label="Quadro"
          value={board}
          onChange={(b) => setParams({ board: b })}
          options={Object.entries(meta.boards).map(([value, label]) => ({ value, label }))}
          size="sm"
        />
      </div>
      <p className="px-4 pt-1 text-sm text-muted-fg sm:px-6">Os cards andam sozinhos: a automação move o lead a cada resposta, toque ou triagem.</p>
      {q.isLoading && <Spinner />}
      {q.error && (
        <div className="p-4">
          <ErrorBox error={q.error} />
        </div>
      )}
      {q.data && (
        <div className="scroll-thin flex min-h-0 flex-1 snap-x gap-3 overflow-x-auto px-4 py-4 sm:px-6">
          {q.data.columns.map((c) => (
            <section key={c.stage} aria-label={c.label} className="flex w-72 shrink-0 snap-start flex-col rounded-xl bg-muted/70">
              <header className="px-3 pt-3 pb-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold">{c.label}</h2>
                  <span className="rounded-full bg-card px-2 text-xs font-bold tabular-nums text-muted-fg">{num(c.count)}</span>
                </div>
                {HELP[c.stage] && <p className="mt-0.5 text-[11px] leading-snug text-subtle-fg">{HELP[c.stage]}</p>}
              </header>
              <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
                {c.leads.map((l) => (
                  <LeadCardView key={l.id} lead={l} onOpen={setOpen} showExpert={expert === 'all'} />
                ))}
                {c.count > c.leads.length && <p className="py-1 text-center text-xs text-subtle-fg">+{num(c.count - c.leads.length)} na tela Leads</p>}
                {c.count === 0 && <p className="py-4 text-center text-xs text-subtle-fg">vazio</p>}
              </div>
            </section>
          ))}
        </div>
      )}
      <LeadDrawer leadId={open} onClose={() => setOpen(null)} />
    </div>
  );
}
