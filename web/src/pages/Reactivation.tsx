import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Repeat } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, PageHeader, Segmented, Spinner, useConfirm, useToast } from '../components/ui';
import { api } from '../lib/api';
import { useApp } from '../lib/app';
import { dateTime, num } from '../lib/format';

interface Batch {
  id: string;
  expertId: string;
  kind: string;
  segment: string;
  size: number;
  startDate: string;
  createdAt: string;
  createdBy: string | null;
  stages: Record<string, number>;
}

const SEGMENT_LABEL: Record<string, string> = { '<30': 'Saíram há menos de 30 dias', '30-90': 'Entre 30 e 90 dias', '>90': 'Há mais de 90 dias', auto: 'Automático (5 dias)' };

export function ReactivationPage() {
  const { meta, expert, expertName, stageLabel, can } = useApp();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const [local, setLocal] = useState(expert !== 'all' ? expert : (meta.experts[0]?.id ?? ''));
  useEffect(() => {
    if (expert !== 'all') setLocal(expert);
  }, [expert]);
  const [segment, setSegment] = useState('<30');
  const [size, setSize] = useState('50');
  const batches = useQuery({ queryKey: ['batches', expert], queryFn: () => api.get<{ batches: Batch[] }>(`/batches?expert=${expert}`) });
  const cand = useQuery({ queryKey: ['candidates', local], queryFn: () => api.get<{ segments: Record<string, number> }>(`/batches/candidates?expert=${local}`), enabled: !!local });
  const create = useMutation({
    mutationFn: () => api.post<{ leads: number }>('/batches', { expertId: local, segment, size: Number(size) }),
    onSuccess: (r) => {
      toast(`Lote criado com ${r.leads} lead(s): o toque 1 sai hoje`);
      void qc.invalidateQueries({ queryKey: ['batches'] });
      void qc.invalidateQueries({ queryKey: ['candidates'] });
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'não criou', 'error'),
  });

  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6">
      <PageHeader
        title="Reativação"
        description="Quem passou pela cadência sem comprar volta em lotes: toque 1 (variantes A/B/C), toque 2 no dia 3, toque 3 no dia 7 e encerramento no dia 10. Depois, nutrição."
      />
      {can('admin', 'dono', 'comercial') && (
        <Card className="mb-4 p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold">Novo lote manual</h2>
            <Segmented label="Expert do lote" value={local} onChange={setLocal} size="sm" options={meta.experts.map((e) => ({ value: e.id, label: e.name }))} />
          </div>
          {cand.isLoading ? (
            <Spinner />
          ) : (
            <div className="grid gap-2 sm:grid-cols-3">
              {(['<30', '30-90', '>90'] as const).map((s) => (
                <label key={s} className={`flex cursor-pointer flex-col rounded-lg border p-3 ${segment === s ? 'border-primary bg-primary-soft' : 'border-line hover:bg-muted'}`}>
                  <span className="flex items-center gap-2 text-sm font-semibold">
                    <input type="radio" name="segment" checked={segment === s} onChange={() => setSegment(s)} className="accent-primary" />
                    {SEGMENT_LABEL[s]}
                  </span>
                  <span className="mt-1 pl-6 text-xs text-muted-fg">{num(cand.data?.segments[s] ?? 0)} disponíveis</span>
                </label>
              ))}
            </div>
          )}
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <Field label="Quantos leads" className="w-36">
              {(id) => <Input id={id} type="number" min={1} max={500} value={size} onChange={(e) => setSize(e.target.value)} />}
            </Field>
            <Button
              variant="primary"
              loading={create.isPending}
              disabled={!Number(size) || !(cand.data?.segments[segment] ?? 0)}
              onClick={async () => {
                if (await confirm({ title: 'Criar lote de reativação?', body: `Até ${size} lead(s) de ${expertName(local)} recebem o toque 1 hoje, a partir das 10h.`, confirm: 'Criar lote' })) create.mutate();
              }}
            >
              Criar lote
            </Button>
          </div>
        </Card>
      )}
      <h2 className="mb-2 text-sm font-bold">Lotes</h2>
      {batches.isLoading && <Spinner />}
      <ErrorBox error={batches.error} />
      {batches.data && batches.data.batches.length === 0 && <Empty icon={<Repeat className="size-8" />} title="Nenhum lote ainda" />}
      <ul className="flex flex-col gap-2">
        {batches.data?.batches.map((b) => (
          <li key={b.id}>
            <Card className="p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold">
                  {expertName(b.expertId)} · {SEGMENT_LABEL[b.segment] ?? b.segment} · {num(b.size)} leads
                </p>
                <p className="text-xs text-subtle-fg">
                  {b.kind === 'auto' ? 'automático' : `por ${b.createdBy ?? '—'}`} · {dateTime(b.createdAt)}
                </p>
              </div>
              <div className="mt-2 flex flex-wrap gap-1">
                {Object.entries(b.stages).map(([s, n]) => (
                  <Badge key={s} tone={s === 'ganho' ? 'green' : s === 'fora' ? 'red' : s === 'conversa' ? 'violet' : 'neutral'}>
                    {stageLabel(s)}: {n}
                  </Badge>
                ))}
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}
