import { useQuery } from '@tanstack/react-query';
import { Flame, Hand, MessageCircleReply } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { LeadCardView } from '../components/LeadCard';
import { LeadDrawer } from '../components/LeadPanel';
import { ErrorBox, PageHeader, Spinner } from '../components/ui';
import { api, type LeadCard } from '../lib/api';
import { useApp } from '../lib/app';
import { num } from '../lib/format';

interface QueueData {
  hot: LeadCard[];
  cibelly: LeadCard[];
  waiting: LeadCard[];
}

function Lane({ title, hint, icon, leads, onOpen, showExpert }: { title: string; hint: string; icon: ReactNode; leads: LeadCard[]; onOpen: (id: string) => void; showExpert: boolean }) {
  return (
    <section aria-label={title} className="flex min-h-0 flex-col rounded-xl bg-muted/70">
      <header className="px-3 pt-3 pb-2">
        <h2 className="flex items-center gap-1.5 text-sm font-bold">
          {icon} {title} <span className="ml-auto rounded-full bg-card px-2 text-xs tabular-nums text-muted-fg">{num(leads.length)}</span>
        </h2>
        <p className="mt-0.5 text-[11px] text-subtle-fg">{hint}</p>
      </header>
      <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
        {leads.map((l) => (
          <LeadCardView key={l.id} lead={l} onOpen={onOpen} showExpert={showExpert} />
        ))}
        {leads.length === 0 && <p className="py-6 text-center text-xs text-subtle-fg">ninguém aqui</p>}
      </div>
    </section>
  );
}

export function QueuePage() {
  const { expert } = useApp();
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['queue', expert], queryFn: () => api.get<QueueData>(`/queue?expert=${expert}`), refetchInterval: 8_000 });
  return (
    <div className="flex h-full min-h-0 flex-col p-4 sm:p-6">
      <PageHeader
        title="Fila da Cibelly"
        description="Quem quer comprar e quem chegou nas últimas 2h, quem está com ela e quem escreveu e espera resposta. Sempre o que espera há mais tempo primeiro."
      />
      {q.isLoading && <Spinner />}
      <ErrorBox error={q.error} />
      {q.data && (
        <div className="grid min-h-0 flex-1 gap-3 md:grid-cols-3">
          <Lane
            title="Quentes"
            hint="Primeiro quem a IA marcou como pronto para comprar (você recebe WhatsApp), depois quem chegou nas últimas 2h."
            icon={<Flame className="size-4 text-warn" />}
            leads={q.data.hot}
            onOpen={setOpen}
            showExpert={expert === 'all'}
          />
          <Lane title="Com a Cibelly" hint="Fora da automação até ela devolver." icon={<Hand className="size-4 text-violet-600" />} leads={q.data.cibelly} onOpen={setOpen} showExpert={expert === 'all'} />
          <Lane title="Esperando resposta" hint="O lead escreveu por último." icon={<MessageCircleReply className="size-4 text-primary" />} leads={q.data.waiting} onOpen={setOpen} showExpert={expert === 'all'} />
        </div>
      )}
      <LeadDrawer leadId={open} onClose={() => setOpen(null)} />
    </div>
  );
}
