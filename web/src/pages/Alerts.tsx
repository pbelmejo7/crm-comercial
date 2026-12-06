import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, CircleExclamationPoint, Info, TriangleExclamationPoint } from 'lucide-react';
import { useState } from 'react';
import { LeadDrawer } from '../components/LeadPanel';
import { Badge, Button, Card, Empty, ErrorBox, PageHeader, Segmented, Spinner } from '../components/ui';
import { api, type Alert } from '../lib/api';
import { dateTime, relative } from '../lib/format';

const ICON = {
  critical: <CircleExclamationPoint className="size-5 text-danger" aria-label="crítico" />,
  warn: <TriangleExclamationPoint className="size-5 text-warn" aria-label="atenção" />,
  info: <Info className="size-5 text-primary" aria-label="informação" />,
};

export function AlertsPage() {
  const qc = useQueryClient();
  const [status, setStatus] = useState('open');
  const [lead, setLead] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['alerts', status], queryFn: () => api.get<{ alerts: Alert[] }>(`/alerts?status=${status}`), refetchInterval: 15_000 });
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['alerts'] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  };
  const resolve = useMutation({ mutationFn: (id: string) => api.post(`/alerts/${id}/resolve`), onSuccess: done });
  const all = useMutation({ mutationFn: () => api.post('/alerts/resolve-all', {}), onSuccess: done });
  const alerts = q.data?.alerts ?? [];
  return (
    <div className="mx-auto max-w-4xl p-4 sm:p-6">
      <PageHeader
        title="Alertas"
        description="Chip caiu, variável faltando, falha de envio, aluno no número de vendas, lead que disse que comprou."
        actions={
          <>
            <Segmented
              label="Mostrar"
              value={status}
              onChange={setStatus}
              size="sm"
              options={[
                { value: 'open', label: 'Abertos' },
                { value: 'all', label: 'Todos' },
              ]}
            />
            {status === 'open' && alerts.length > 1 && (
              <Button size="sm" onClick={() => all.mutate()} loading={all.isPending}>
                Resolver todos
              </Button>
            )}
          </>
        }
      />
      {q.isLoading && <Spinner />}
      <ErrorBox error={q.error} />
      {q.data && alerts.length === 0 && <Empty icon={<Bell className="size-8" />} title="Nenhum alerta aberto" />}
      <ul className="flex flex-col gap-2">
        {alerts.map((a) => (
          <li key={a.id}>
            <Card className="flex gap-3 p-3">
              <div className="pt-0.5">{ICON[a.severity]}</div>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">{a.title}</p>
                {a.body && <p className="mt-0.5 text-sm whitespace-pre-wrap text-muted-fg">{a.body}</p>}
                <p className="mt-1 text-xs text-subtle-fg">
                  {dateTime(a.createdAt)} ({relative(a.createdAt)}){a.resolvedAt ? ` · resolvido ${relative(a.resolvedAt)}${a.resolvedBy ? ` por ${a.resolvedBy}` : ''}` : ''}
                </p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1.5">
                {a.leadId && (
                  <Button size="sm" variant="ghost" onClick={() => setLead(a.leadId)}>
                    Ver lead
                  </Button>
                )}
                {a.resolvedAt ? (
                  <Badge tone="green">resolvido</Badge>
                ) : (
                  <Button size="sm" onClick={() => resolve.mutate(a.id)} loading={resolve.isPending && resolve.variables === a.id}>
                    Resolvido
                  </Button>
                )}
              </div>
            </Card>
          </li>
        ))}
      </ul>
      <LeadDrawer leadId={lead} onClose={() => setLead(null)} />
    </div>
  );
}
