import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Send } from 'lucide-react';
import { Fragment, useState } from 'react';
import { Badge, Button, Card, Empty, ErrorBox, PageHeader, Segmented, Spinner, useToast } from '../components/ui';
import { api, type ExpertStats, type ReportData } from '../lib/api';
import { useApp } from '../lib/app';
import { dateTime, num } from '../lib/format';

interface Report {
  id: string;
  kind: string;
  from: string;
  to: string;
  body: string;
  createdAt: string;
  sentAt: string | null;
}

type NumKey = 'newLeads' | 'firstContacts' | 'replied' | 'hot' | 'cibelly' | 'cibellyWon' | 'won' | 'optOut' | 'alunos' | 'touchesSkipped' | 'waiting';

const ROWS: { key: NumKey | 'conversion'; label: string; hint?: string }[] = [
  { key: 'newLeads', label: 'Leads novos' },
  { key: 'firstContacts', label: '1º contato (00) enviado' },
  { key: 'replied', label: 'Leads antigos que responderam' },
  { key: 'hot', label: 'Leads quentes', hint: 'a IA viu intenção de compra' },
  { key: 'cibelly', label: 'Cibelly pegou' },
  { key: 'cibellyWon', label: 'Vendas da Cibelly' },
  { key: 'won', label: 'Vendas' },
  { key: 'conversion', label: 'Conversão', hint: 'vendas ÷ leads novos' },
  { key: 'optOut', label: 'Saíram (opt-out)' },
  { key: 'alunos', label: 'Aluno/suporte' },
  { key: 'touchesSkipped', label: 'Toques pulados' },
  { key: 'waiting', label: 'Esperando resposta agora' },
];

const pctText = (won: number, leads: number) => (leads ? `${(Math.round((won / leads) * 1000) / 10).toFixed(1).replace('.', ',')}%` : '—');
const share = (part: number, total: number) => (total ? ` (${String(Math.round((part / total) * 100))}%)` : '');

function cell(e: ExpertStats, key: (typeof ROWS)[number]['key']) {
  return key === 'conversion' ? pctText(e.won, e.newLeads) : num(e[key]);
}

export function ReportsPage() {
  const { expert, can } = useApp();
  const qc = useQueryClient();
  const toast = useToast();
  const [days, setDays] = useState('7');
  const stats = useQuery({ queryKey: ['stats', expert, days], queryFn: () => api.get<ReportData>(`/stats?expert=${expert}&days=${days}`) });
  const reports = useQuery({ queryKey: ['reports'], queryFn: () => api.get<{ reports: Report[] }>('/reports') });
  const [open, setOpen] = useState<string | null>(null);
  const gen = useMutation({
    mutationFn: () => api.post<{ id: string }>('/reports', { days: Number(days) }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['reports'] });
      setOpen(r.id);
      toast('Relatório gerado');
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'erro', 'error'),
  });
  const send = useMutation({
    mutationFn: (id: string) => api.post<{ sent: number }>(`/reports/${id}/send`, {}),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['reports'] });
      toast(`Relatório enviado para ${String(r.sent)} ${r.sent === 1 ? 'número' : 'números'}`);
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'erro', 'error'),
  });
  const experts = stats.data?.experts ?? [];
  const sum = (key: NumKey) => experts.reduce((a, e) => a + e[key], 0);
  const total = (key: (typeof ROWS)[number]['key']) => (key === 'conversion' ? pctText(sum('won'), sum('newLeads')) : num(sum(key)));
  const withFlows = experts.filter((e) => e.flows.length);

  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6">
      <PageHeader
        title="Relatórios"
        description="O analista fecha o dia e a semana nos horários de Configurações e manda no Telegram e no WhatsApp dos números cadastrados, com uma leitura da IA quando a chave estiver configurada."
        actions={
          <>
            <Segmented
              label="Período"
              value={days}
              onChange={setDays}
              size="sm"
              options={[
                { value: '1', label: 'Hoje' },
                { value: '7', label: '7 dias' },
                { value: '30', label: '30 dias' },
              ]}
            />
            {can('admin', 'dono') && (
              <Button variant="primary" loading={gen.isPending} onClick={() => gen.mutate()}>
                Gerar relatório agora
              </Button>
            )}
          </>
        }
      />
      {stats.isLoading && <Spinner />}
      <ErrorBox error={stats.error} />
      {stats.data && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-subtle-fg">
                  <th className="px-4 py-2 font-semibold">Indicador</th>
                  {experts.map((e) => (
                    <th key={e.expertId} className="px-4 py-2 text-right font-semibold">
                      {e.name}
                    </th>
                  ))}
                  {experts.length > 1 && <th className="px-4 py-2 text-right font-semibold">Total</th>}
                </tr>
              </thead>
              <tbody>
                {ROWS.map((r) => (
                  <tr key={r.key} className="border-b border-line last:border-0">
                    <td className="px-4 py-2">
                      {r.label}
                      {r.hint && <span className="ml-1.5 text-xs text-subtle-fg">({r.hint})</span>}
                    </td>
                    {experts.map((e) => (
                      <td key={e.expertId} className="px-4 py-2 text-right tabular-nums">
                        {cell(e, r.key)}
                      </td>
                    ))}
                    {experts.length > 1 && <td className="px-4 py-2 text-right font-semibold tabular-nums">{total(r.key)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="border-t border-line px-4 py-2 text-xs text-subtle-fg">
            IA no período: {num(stats.data.aiCalls)} chamadas · US$ {stats.data.aiCostUsd.toFixed(2)} · alertas abertos: {num(stats.data.alertsOpened)}
          </p>
        </Card>
      )}

      {stats.data && (
        <>
          <h2 className="mt-6 mb-1 text-sm font-bold">Fluxos no período</h2>
          <p className="mb-2 text-xs text-subtle-fg">Resposta e saída contam nas 24h depois do envio. A venda conta para o último fluxo que o lead recebeu antes de comprar.</p>
          {withFlows.length === 0 ? (
            <Card className="px-4 py-3 text-sm text-subtle-fg">Nenhum fluxo enviado no período.</Card>
          ) : (
            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-left text-xs text-subtle-fg">
                      <th className="px-4 py-2 font-semibold">Fluxo</th>
                      <th className="px-4 py-2 text-right font-semibold">Enviados</th>
                      <th className="px-4 py-2 text-right font-semibold">Responderam</th>
                      <th className="px-4 py-2 text-right font-semibold">Saíram</th>
                      <th className="px-4 py-2 text-right font-semibold">Vendas</th>
                    </tr>
                  </thead>
                  <tbody>
                    {withFlows.map((e) => (
                      <Fragment key={e.expertId}>
                        {withFlows.length > 1 && (
                          <tr className="border-b border-line bg-muted">
                            <td colSpan={5} className="px-4 py-1.5 text-xs font-bold">
                              {e.name}
                            </td>
                          </tr>
                        )}
                        {e.flows.map((f) => (
                          <tr key={`${e.expertId}-${f.code}`} className="border-b border-line last:border-0">
                            <td className="px-4 py-2">
                              <span className="mr-2 font-mono text-xs font-bold">{f.code}</span>
                              {f.name}
                            </td>
                            <td className="px-4 py-2 text-right tabular-nums">{num(f.sent)}</td>
                            <td className="px-4 py-2 text-right tabular-nums">
                              {num(f.replied)}
                              <span className="text-xs text-subtle-fg">{share(f.replied, f.sent)}</span>
                            </td>
                            <td className="px-4 py-2 text-right tabular-nums">
                              {num(f.optOut)}
                              <span className="text-xs text-subtle-fg">{share(f.optOut, f.sent)}</span>
                            </td>
                            <td className="px-4 py-2 text-right font-semibold tabular-nums">{num(f.won)}</td>
                          </tr>
                        ))}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </>
      )}

      <h2 className="mt-6 mb-2 text-sm font-bold">Relatórios gerados</h2>
      {reports.isLoading && <Spinner />}
      {reports.data && reports.data.reports.length === 0 && <Empty icon={<FileText className="size-8" />} title="Nenhum relatório ainda" />}
      <ul className="flex flex-col gap-2">
        {reports.data?.reports.map((r) => (
          <li key={r.id}>
            <Card>
              <button type="button" onClick={() => setOpen(open === r.id ? null : r.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left" aria-expanded={open === r.id}>
                <FileText className="size-4 text-subtle-fg" aria-hidden />
                <span className="flex-1 text-sm font-semibold">
                  {r.kind === 'daily' ? 'Diário' : r.kind === 'weekly' ? 'Semanal' : 'Manual'} · {dateTime(r.from)} → {dateTime(r.to)}
                </span>
                {r.sentAt ? <Badge tone="green">enviado {dateTime(r.sentAt)}</Badge> : <Badge>só no CRM</Badge>}
              </button>
              {open === r.id && (
                <div className="border-t border-line">
                  <pre className="px-4 py-3 font-sans text-sm whitespace-pre-wrap text-fg">{r.body}</pre>
                  {can('admin', 'dono') && (
                    <div className="flex flex-wrap items-center gap-3 border-t border-line px-4 py-2.5">
                      <Button size="sm" icon={<Send className="size-3.5" aria-hidden />} loading={send.isPending && send.variables === r.id} onClick={() => send.mutate(r.id)}>
                        Mandar no WhatsApp
                      </Button>
                      <span className="text-xs text-subtle-fg">Vai para os números de relatório cadastrados em Configurações.</span>
                    </div>
                  )}
                </div>
              )}
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}
