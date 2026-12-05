import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, Empty, ErrorBox, PageHeader, Segmented, Spinner, useToast } from '../components/ui';
import { api, type ReportData } from '../lib/api';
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

const ROWS: { key: 'newLeads' | 'firstContacts' | 'replied' | 'cibelly' | 'won' | 'optOut' | 'alunos' | 'touchesSkipped'; label: string }[] = [
  { key: 'newLeads', label: 'Leads novos' },
  { key: 'firstContacts', label: '1º contato (00) enviado' },
  { key: 'replied', label: 'Leads antigos que responderam' },
  { key: 'cibelly', label: 'Cibelly pegou' },
  { key: 'won', label: 'Vendas' },
  { key: 'optOut', label: 'Saíram (opt-out)' },
  { key: 'alunos', label: 'Aluno/suporte' },
  { key: 'touchesSkipped', label: 'Toques pulados' },
];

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
  const total = (key: (typeof ROWS)[number]['key']) => stats.data?.experts.reduce((a, e) => a + e[key], 0) ?? 0;

  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6">
      <PageHeader
        title="Relatórios"
        description="O analista fecha o dia às 21h30 e a semana na sexta ao meio-dia (com leitura da IA quando a chave estiver configurada)."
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
                  {stats.data.experts.map((e) => (
                    <th key={e.expertId} className="px-4 py-2 text-right font-semibold">
                      {e.name}
                    </th>
                  ))}
                  {stats.data.experts.length > 1 && <th className="px-4 py-2 text-right font-semibold">Total</th>}
                </tr>
              </thead>
              <tbody>
                {ROWS.map((r) => (
                  <tr key={r.key} className="border-b border-line last:border-0">
                    <td className="px-4 py-2">{r.label}</td>
                    {stats.data!.experts.map((e) => (
                      <td key={e.expertId} className="px-4 py-2 text-right tabular-nums">
                        {num(e[r.key])}
                      </td>
                    ))}
                    {stats.data!.experts.length > 1 && <td className="px-4 py-2 text-right font-semibold tabular-nums">{num(total(r.key))}</td>}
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
                {r.sentAt ? <Badge tone="green">enviado no Telegram</Badge> : <Badge>só no CRM</Badge>}
              </button>
              {open === r.id && <pre className="border-t border-line px-4 py-3 font-sans text-sm whitespace-pre-wrap text-fg">{r.body}</pre>}
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}
