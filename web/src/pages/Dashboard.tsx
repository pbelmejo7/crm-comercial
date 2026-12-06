import { useQuery } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router';
import { Card, ErrorBox, PageHeader, Spinner, Stat } from '../components/ui';
import { api, type Instance, type ReportData } from '../lib/api';
import { useApp } from '../lib/app';
import { num, relative } from '../lib/format';

interface Dashboard {
  sendMode: string;
  today: ReportData;
  week: ReportData;
  pending: { approvals: number; queued: number; failed: number; unread: number; waiting: number };
  alerts: { open: number; critical: number };
  worker: { lastBeat: string | null; alive: boolean };
}

function sum(d: ReportData, key: 'newLeads' | 'firstContacts' | 'replied' | 'cibelly' | 'won' | 'optOut' | 'alunos') {
  return d.experts.reduce((a, e) => a + e[key], 0);
}

const TOUCH_COLUMNS = ['d0', 'd1', 'd2', 'd3', 'd5', 'd7', 'r1', 'r2', 'r3', 'r_fim', 'n1', 'manual'];

/** Contagem por etapa: uma série só, uma cor; o número fica em texto ao lado (vale como tabela). */
function StageBars({ title, stages, counts, stageLabel }: { title: string; stages: string[]; counts: Record<string, number>; stageLabel: (s: string) => string }) {
  const max = Math.max(1, ...stages.map((s) => counts[s] ?? 0));
  return (
    <div>
      <p className="mb-2 text-xs font-bold tracking-wide text-subtle-fg uppercase">{title}</p>
      <ul className="flex flex-col gap-2">
        {stages.map((s) => {
          const v = counts[s] ?? 0;
          return (
            <li key={s} title={`${stageLabel(s)}: ${v} lead${v === 1 ? '' : 's'}`}>
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <span className="truncate text-muted-fg">{stageLabel(s)}</span>
                <span className="font-semibold tabular-nums">{num(v)}</span>
              </div>
              <div className="mt-1 h-2 w-full bg-muted">
                <div className="h-2 rounded-r-[4px] bg-primary" style={{ width: `${(v / max) * 100}%` }} />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function DashboardPage() {
  const { expert, stageLabel, meta } = useApp();
  const q = useQuery({ queryKey: ['dashboard', expert], queryFn: () => api.get<Dashboard>(`/dashboard?expert=${expert}`), refetchInterval: 20_000 });
  const chips = useQuery({ queryKey: ['instances'], queryFn: () => api.get<{ instances: Instance[] }>('/instances'), refetchInterval: 30_000 });

  if (q.isLoading) return <Spinner />;
  if (!q.data) return <div className="p-4"><ErrorBox error={q.error} /></div>;
  const d = q.data;
  const stages: Record<string, number> = {};
  for (const e of d.today.experts) for (const [k, v] of Object.entries(e.stages)) stages[k] = (stages[k] ?? 0) + v;
  const byBoard = (b: string) => Object.keys(meta.stages).filter((s) => meta.stages[s]?.board === b);
  const visibleChips = (chips.data?.instances ?? []).filter((i) => expert === 'all' || i.expertId === expert);

  return (
    <div className="mx-auto max-w-7xl p-4 sm:p-6">
      <PageHeader title="Painel" description="Números de hoje (desde 00h) e o que está esperando alguém agora." />

      <section aria-label="Hoje" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Leads novos" value={num(sum(d.today, 'newLeads'))} sub={`${num(sum(d.week, 'newLeads'))} em 7 dias`} />
        <Stat label="1º contato enviado" value={num(sum(d.today, 'firstContacts'))} sub="áudio + link (00)" />
        <Stat label="Responderam" value={num(sum(d.today, 'replied'))} sub="leads antigos que voltaram" />
        <Stat label="Cibelly pegou" value={num(sum(d.today, 'cibelly'))} />
        <Stat label="Vendas" value={num(sum(d.today, 'won'))} sub={`${num(sum(d.week, 'won'))} em 7 dias`} />
        <Stat label="Saíram (opt-out)" value={num(sum(d.today, 'optOut'))} sub={`${num(sum(d.today, 'alunos'))} alunos/suporte`} />
      </section>

      <section aria-label="Esperando ação" className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { to: '/conversas?filtro=waiting', label: 'Esperando resposta', value: d.pending.waiting, hint: 'lead escreveu por último' },
          { to: '/conversas?filtro=unread', label: 'Não lidas', value: d.pending.unread, hint: 'conversas com mensagem nova' },
          { to: '/aprovacao', label: 'Aprovações', value: d.pending.approvals, hint: 'fluxos esperando OK' },
          { to: '/alertas', label: 'Alertas abertos', value: d.alerts.open, hint: d.alerts.critical ? `${d.alerts.critical} crítico(s)` : 'nenhum crítico' },
        ].map((x) => (
          <Link key={x.to} to={x.to} className="group rounded-xl border border-line bg-card p-3 shadow-card transition-colors hover:border-primary/40">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-muted-fg">{x.label}</p>
              <ArrowRight className="size-3.5 text-subtle-fg transition-transform group-hover:translate-x-0.5" aria-hidden />
            </div>
            <p className="mt-1 text-2xl font-bold tabular-nums">{num(x.value)}</p>
            <p className="text-xs text-subtle-fg">{x.hint}</p>
          </Link>
        ))}
      </section>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Card className="p-4 lg:col-span-2">
          <h2 className="mb-3 text-sm font-bold">Onde estão os leads agora</h2>
          <div className="grid gap-5 sm:grid-cols-2">
            <StageBars title="Entrada" stages={byBoard('entrada')} counts={stages} stageLabel={stageLabel} />
            <StageBars title="Cadência" stages={byBoard('cadencia')} counts={stages} stageLabel={stageLabel} />
            <StageBars title="Reativação e nutrição" stages={byBoard('reativacao')} counts={stages} stageLabel={stageLabel} />
            <StageBars title="Resultado" stages={byBoard('resultado')} counts={stages} stageLabel={stageLabel} />
          </div>
        </Card>

        <div className="flex flex-col gap-4">
          <Card className="p-4">
            <h2 className="mb-3 text-sm font-bold">Chips</h2>
            {visibleChips.length === 0 ? (
              <p className="text-sm text-muted-fg">
                Nenhum chip ainda. <Link to="/chips" className="font-semibold text-primary">Conectar</Link>
              </p>
            ) : (
              <ul className="flex flex-col gap-2">
                {visibleChips.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="flex items-center gap-2">
                      <span className={`size-2 rounded-full ${c.status === 'open' ? 'bg-accent' : c.status === 'connecting' ? 'bg-amber-500' : 'bg-danger'}`} aria-hidden />
                      <span className="font-medium">{c.label}</span>
                      <span className="text-xs text-subtle-fg">{c.status === 'open' ? 'conectado' : c.status === 'connecting' ? 'conectando' : 'desconectado'}</span>
                    </span>
                    <span className="text-xs tabular-nums text-muted-fg">
                      {c.sentToday}/{c.dailyCap} hoje{!c.sendingEnabled && ' · envio pausado'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card className="p-4">
            <h2 className="mb-2 text-sm font-bold">Orquestrador</h2>
            <p className="text-sm text-muted-fg">
              {d.worker.alive ? 'Funcionando' : 'Sem sinal'} · último ciclo {relative(d.worker.lastBeat) || 'nunca'}
            </p>
            <p className="mt-1 text-sm text-muted-fg">
              {num(d.pending.queued)} fluxo(s) na fila · {num(d.pending.failed)} falha(s) em 24h
            </p>
          </Card>
        </div>
      </div>

      <Card className="mt-4 overflow-hidden">
        <h2 className="px-4 pt-4 text-sm font-bold">Toques enviados</h2>
        <div className="overflow-x-auto">
          <table className="mt-2 w-full min-w-[640px] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-subtle-fg">
                <th className="px-4 py-2 font-semibold">Expert</th>
                <th className="px-2 py-2 font-semibold">Período</th>
                {TOUCH_COLUMNS.map((t) => (
                  <th key={t} className="px-2 py-2 text-right font-semibold">
                    {t === 'manual' ? 'Manual' : t === 'r_fim' ? 'R fim' : t.toUpperCase()}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(['today', 'week'] as const).flatMap((period) =>
                d[period].experts.map((e) => (
                  <tr key={`${period}-${e.expertId}`} className="border-b border-line last:border-0">
                    <td className="px-4 py-2 font-medium">{e.name}</td>
                    <td className="px-2 py-2 text-muted-fg">{period === 'today' ? 'hoje' : '7 dias'}</td>
                    {TOUCH_COLUMNS.map((t) => (
                      <td key={t} className="px-2 py-2 text-right tabular-nums">
                        {e.touches[t] ?? <span className="text-slate-300">0</span>}
                      </td>
                    ))}
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
