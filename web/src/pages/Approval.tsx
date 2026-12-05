import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCheck, ChevronDown, Music } from 'lucide-react';
import { useState } from 'react';
import { LeadDrawer } from '../components/LeadPanel';
import { Badge, Button, Card, clsx, Empty, ErrorBox, PageHeader, Segmented, Spinner, useConfirm, useToast } from '../components/ui';
import { api, mediaUrl, type RenderedStep, type Run } from '../lib/api';
import { useApp } from '../lib/app';
import { dateTime, relative } from '../lib/format';

function RunPreview({ runId }: { runId: string }) {
  const q = useQuery({ queryKey: ['run-preview', runId], queryFn: () => api.get<{ steps: RenderedStep[]; missing: string[] }>(`/runs/${runId}/preview`) });
  if (q.isLoading) return <Spinner label="Montando as mensagens" />;
  if (!q.data) return <ErrorBox error={q.error} />;
  return (
    <div className="chat-bg flex flex-col gap-1.5 rounded-lg p-3">
      {q.data.missing.length > 0 && <p className="text-xs font-semibold text-danger">Faltam variáveis: {q.data.missing.join(', ')} (o fluxo não sai até preencher)</p>}
      {q.data.steps.map((s) => (
        <div key={s.position} className="ml-auto max-w-[85%] rounded-xl rounded-br-sm bg-bubble-out px-3 py-1.5 text-sm shadow-card">
          {s.kind === 'audio' ? (
            <span className="flex items-center gap-2">
              <Music className="size-4 text-accent" aria-hidden />
              {s.mediaId ? <audio controls preload="none" src={mediaUrl(s.mediaId)} className="h-9 w-56" /> : 'áudio'}
              <span className="text-xs text-subtle-fg">{s.audioName}</span>
            </span>
          ) : (
            <p className="whitespace-pre-wrap">{s.text}</p>
          )}
        </div>
      ))}
    </div>
  );
}

export function ApprovalPage() {
  const { expert, expertName, can } = useApp();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const [status, setStatus] = useState('awaiting_approval');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [lead, setLead] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['runs', status, expert], queryFn: () => api.get<{ runs: Run[] }>(`/runs?status=${status}&expert=${expert}`), refetchInterval: 10_000 });
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['runs'] });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  };
  const approve = useMutation({ mutationFn: (id: string) => api.post(`/runs/${id}/approve`), onSuccess: done, onError: (e) => toast(e instanceof Error ? e.message : 'erro', 'error') });
  const reject = useMutation({ mutationFn: (id: string) => api.post(`/runs/${id}/reject`), onSuccess: done, onError: (e) => toast(e instanceof Error ? e.message : 'erro', 'error') });
  const retry = useMutation({ mutationFn: (id: string) => api.post(`/runs/${id}/retry`), onSuccess: done, onError: (e) => toast(e instanceof Error ? e.message : 'erro', 'error') });
  const all = useMutation({
    mutationFn: () => api.post<{ approved: number }>('/runs/approve-all', expert === 'all' ? {} : { expertId: expert }),
    onSuccess: (r) => {
      toast(`${r.approved} disparo(s) aprovados`);
      done();
    },
  });
  const canAct = can('admin', 'dono', 'comercial');
  const runs = q.data?.runs ?? [];

  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6">
      <PageHeader
        title="Aprovação de disparos"
        description="No modo aprovação, cada fluxo espera um OK. O que não for aprovado no dia é pulado (a cadência segue)."
        actions={
          status === 'awaiting_approval' &&
          canAct &&
          runs.length > 0 && (
            <Button
              variant="accent"
              icon={<CheckCheck className="size-4" />}
              loading={all.isPending}
              onClick={async () => {
                if (await confirm({ title: 'Aprovar todos?', body: `${runs.length} disparo(s) de hoje vão sair, respeitando o intervalo de cada chip.`, confirm: 'Aprovar todos' })) all.mutate();
              }}
            >
              Aprovar todos ({runs.length})
            </Button>
          )
        }
      />
      <div className="mb-3">
        <Segmented
          label="Situação"
          value={status}
          onChange={setStatus}
          size="sm"
          options={[
            { value: 'awaiting_approval', label: 'Esperando OK' },
            { value: 'scheduled', label: 'Na fila' },
            { value: 'failed', label: 'Com falha' },
            { value: 'recent', label: 'Últimos' },
          ]}
        />
      </div>
      {q.isLoading && <Spinner />}
      <ErrorBox error={q.error} />
      {q.data && runs.length === 0 && <Empty icon={<CheckCheck className="size-8" />} title="Nada por aqui" />}
      <ul className="flex flex-col gap-2">
        {runs.map((r) => (
          <li key={r.id}>
            <Card className="overflow-hidden">
              <div className="flex flex-wrap items-center gap-3 p-3">
                <button type="button" onClick={() => setExpanded(expanded === r.id ? null : r.id)} className="flex min-w-0 flex-1 items-center gap-3 text-left" aria-expanded={expanded === r.id}>
                  <ChevronDown className={clsx('size-4 shrink-0 text-subtle-fg transition-transform', expanded === r.id && 'rotate-180')} aria-hidden />
                  <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs font-bold">{r.flowCode}</span>
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold">
                      {r.leadName} <span className="font-normal text-muted-fg">· {r.leadPhone}</span>
                    </span>
                    <span className="block truncate text-xs text-muted-fg">
                      {r.flowName} · {r.touchLabel} · {expertName(r.expertId)} · {status === 'recent' ? dateTime(r.finishedAt ?? r.createdAt) : relative(r.scheduledFor)}
                    </span>
                  </span>
                </button>
                {r.status === 'failed' && r.lastError && <Badge tone="red">{r.lastError}</Badge>}
                {status === 'recent' && (
                  <Badge tone={r.status === 'sent' ? 'green' : r.status === 'failed' ? 'red' : 'neutral'}>
                    {r.status === 'sent' ? 'enviado' : r.status === 'failed' ? 'falhou' : r.status === 'skipped' ? `pulado: ${r.skipReason ?? ''}` : `cancelado: ${r.skipReason ?? ''}`}
                  </Badge>
                )}
                <div className="flex gap-1.5">
                  <Button size="sm" variant="ghost" onClick={() => setLead(r.leadId)}>
                    Conversa
                  </Button>
                  {canAct && r.status === 'awaiting_approval' && (
                    <>
                      <Button size="sm" onClick={() => reject.mutate(r.id)} loading={reject.isPending && reject.variables === r.id}>
                        Pular
                      </Button>
                      <Button size="sm" variant="accent" onClick={() => approve.mutate(r.id)} loading={approve.isPending && approve.variables === r.id}>
                        Aprovar
                      </Button>
                    </>
                  )}
                  {canAct && r.status === 'failed' && (
                    <Button size="sm" variant="primary" onClick={() => retry.mutate(r.id)} loading={retry.isPending && retry.variables === r.id}>
                      Tentar de novo
                    </Button>
                  )}
                </div>
              </div>
              {expanded === r.id && (
                <div className="border-t border-line p-3">
                  <RunPreview runId={r.id} />
                </div>
              )}
            </Card>
          </li>
        ))}
      </ul>
      <LeadDrawer leadId={lead} onClose={() => setLead(null)} />
    </div>
  );
}
