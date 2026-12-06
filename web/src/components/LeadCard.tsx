import { Clock, Flame, CirclePause } from 'lucide-react';
import { serverNow, type LeadCard as Lead } from '../lib/api';
import { useApp } from '../lib/app';
import { PROFILE_LABEL, relative, shortWhen } from '../lib/format';
import { Badge, clsx } from './ui';

function hotLeft(until: string): string {
  const min = Math.round((new Date(until).getTime() - serverNow()) / 60_000);
  if (min <= 0) return 'janela quente acabou';
  return `quente · faltam ${min >= 60 ? `${Math.floor(min / 60)}h${String(min % 60).padStart(2, '0')}` : `${min} min`}`;
}

const TRACK = new Set(['d0', 'd1', 'd2', 'd3', 'd5', 'd7', 'r1', 'r2', 'r3', 'r_fim', 'nutricao']);

export function LeadCardView({ lead, onOpen, showExpert }: { lead: Lead; onOpen: (id: string) => void; showExpert?: boolean }) {
  const { expertName } = useApp();
  const hot = (lead.stage === 'novo' || lead.stage === 'atendimento') && lead.hotUntil;
  const waiting = lead.lastMessageDir === 'in' && !['ganho', 'aluno', 'fora', 'pessoal'].includes(lead.stage);
  return (
    <button
      type="button"
      onClick={() => onOpen(lead.id)}
      className={clsx(
        'w-full rounded-lg border bg-card p-2.5 text-left shadow-card transition-colors hover:border-primary/50',
        waiting ? 'border-l-4 border-y-line border-r-line border-l-primary' : 'border-line',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 truncate text-sm font-semibold">{lead.name}</p>
        <span className="shrink-0 text-[11px] tabular-nums text-subtle-fg">{shortWhen(lead.lastMessageAt ?? lead.createdAt)}</span>
      </div>
      <p className="truncate text-xs text-muted-fg">{lead.phoneLabel}</p>
      {lead.lastMessagePreview && (
        <p className={clsx('mt-1 line-clamp-2 text-xs', lead.lastMessageDir === 'in' ? 'text-fg' : 'text-subtle-fg')}>
          {lead.lastMessageDir === 'out' && <span className="font-medium">Você: </span>}
          {lead.lastMessagePreview}
        </p>
      )}
      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        {lead.unread > 0 && <Badge tone="blue">{lead.unread} nova{lead.unread > 1 ? 's' : ''}</Badge>}
        {lead.hotAt && (
          <Badge tone="red">
            <Flame className="size-3" aria-hidden /> quer comprar · {relative(lead.hotAt)}
          </Badge>
        )}
        {lead.aiPaused && (
          <Badge>
            <CirclePause className="size-3" aria-hidden /> IA pausada
          </Badge>
        )}
        {hot && !lead.hotAt && (
          <Badge tone="amber">
            <Flame className="size-3" aria-hidden /> {hotLeft(lead.hotUntil!)}
          </Badge>
        )}
        {TRACK.has(lead.stage) && lead.nextTouchAt && (
          <Badge>
            <Clock className="size-3" aria-hidden /> {relative(lead.nextTouchAt)}
          </Badge>
        )}
        {lead.estagio && <Badge>{lead.estagio}</Badge>}
        {lead.profile && <Badge tone="violet">{PROFILE_LABEL[lead.profile]}</Badge>}
        {lead.variant && <Badge>var. {lead.variant}</Badge>}
        {showExpert && <Badge>{expertName(lead.expertId)}</Badge>}
      </div>
    </button>
  );
}
