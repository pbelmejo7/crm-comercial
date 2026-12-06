import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileUp, Search, UserPlus } from 'lucide-react';
import { useDeferredValue, useState } from 'react';
import { LeadDrawer, stageTone } from '../components/LeadPanel';
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Modal, PageHeader, Select, Spinner, Textarea, useToast } from '../components/ui';
import { api, type LeadCard } from '../lib/api';
import { useApp } from '../lib/app';
import { num, shortWhen } from '../lib/format';

function NewLeadModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { meta, expert } = useApp();
  const qc = useQueryClient();
  const toast = useToast();
  const [expertId, setExpertId] = useState(expert !== 'all' ? expert : (meta.experts[0]?.id ?? ''));
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const m = useMutation({
    mutationFn: () => api.post('/leads', { expertId, phone, name: name || undefined }),
    onSuccess: () => {
      toast('Lead cadastrado: entra no D0 amanhã');
      void qc.invalidateQueries({ queryKey: ['leads'] });
      setPhone('');
      setName('');
      onClose();
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'não cadastrou', 'error'),
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Cadastrar lead"
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" loading={m.isPending} disabled={!phone} onClick={() => m.mutate()}>
            Cadastrar
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Expert">
          {(id) => (
            <Select id={id} value={expertId} onChange={(e) => setExpertId(e.target.value)}>
              {meta.experts.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="WhatsApp" hint="Com DDD. Ex.: (11) 98888-7777">
          {(id) => <Input id={id} inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />}
        </Field>
        <Field label="Nome (opcional)">{(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      </div>
    </Modal>
  );
}

function ImportModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { meta, expert } = useApp();
  const qc = useQueryClient();
  const toast = useToast();
  const [expertId, setExpertId] = useState(expert !== 'all' ? expert : (meta.experts[0]?.id ?? ''));
  const [text, setText] = useState('');
  const [result, setResult] = useState<{ created: number; existing: number; ignored: number; errors: string[] } | null>(null);
  const m = useMutation({
    mutationFn: () => api.post<{ created: number; existing: number; ignored: number; errors: string[] }>('/leads/import', { expertId, text }),
    onSuccess: (r) => {
      setResult(r);
      void qc.invalidateQueries({ queryKey: ['leads'] });
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'não importou', 'error'),
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Importar base antiga"
      footer={
        <>
          <Button onClick={onClose}>Fechar</Button>
          <Button variant="primary" loading={m.isPending} disabled={!text.trim()} onClick={() => m.mutate()}>
            Importar
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-fg">
          Uma pessoa por linha: <code className="rounded bg-muted px-1">telefone; nome</code>. Entram como <strong>Encerrado</strong> (base) e seguem para a reativação. Números da equipe e
          compradores são ignorados.
        </p>
        <Field label="Expert">
          {(id) => (
            <Select id={id} value={expertId} onChange={(e) => setExpertId(e.target.value)}>
              {meta.experts.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Lista">{(id) => <Textarea id={id} rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder={'11988887777; Maria\n21977776666; João'} className="font-mono text-xs" />}</Field>
        {result && (
          <div className="rounded-lg bg-accent-soft p-3 text-sm text-accent">
            {result.created} novos · {result.existing} já existiam · {result.ignored} ignorados (equipe/compradores)
            {result.errors.length > 0 && <p className="mt-1 text-danger">{result.errors.join(' · ')}</p>}
          </div>
        )}
      </div>
    </Modal>
  );
}

export function LeadsPage() {
  const { expert, meta, stageLabel, expertName } = useApp();
  const [search, setSearch] = useState('');
  const [stage, setStage] = useState('');
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const q = useDeferredValue(search);
  const list = useQuery({
    queryKey: ['leads', expert, stage, q, page],
    queryFn: () => api.get<{ leads: LeadCard[]; total: number }>(`/leads?expert=${expert}&stage=${stage}&q=${encodeURIComponent(q)}&page=${page}`),
  });
  const pages = Math.ceil((list.data?.total ?? 0) / 50);

  return (
    <div className="mx-auto max-w-6xl p-4 sm:p-6">
      <PageHeader
        title="Leads"
        description="Todos os leads, com busca. Cadastre à mão ou traga a base antiga para reativar."
        actions={
          <>
            <Button icon={<FileUp className="size-4" />} onClick={() => setImportOpen(true)}>
              Importar base
            </Button>
            <Button variant="primary" icon={<UserPlus className="size-4" />} onClick={() => setNewOpen(true)}>
              Novo lead
            </Button>
          </>
        }
      />
      <div className="mb-3 flex flex-wrap gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle-fg" aria-hidden />
          <Input
            aria-label="Buscar lead"
            placeholder="Nome ou número"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(0);
            }}
            className="pl-9"
          />
        </div>
        <Select
          aria-label="Etapa"
          value={stage}
          onChange={(e) => {
            setStage(e.target.value);
            setPage(0);
          }}
          className="w-56"
        >
          <option value="">Todas as etapas</option>
          {Object.entries(meta.stages).map(([k, v]) => (
            <option key={k} value={k}>
              {v.label}
            </option>
          ))}
        </Select>
      </div>
      {list.isLoading && <Spinner />}
      <ErrorBox error={list.error} />
      {list.data && list.data.leads.length === 0 && <Empty title="Nenhum lead encontrado" />}
      {list.data && list.data.leads.length > 0 && (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-subtle-fg">
                  <th className="px-3 py-2 font-semibold">Lead</th>
                  <th className="px-3 py-2 font-semibold">Etapa</th>
                  {expert === 'all' && <th className="px-3 py-2 font-semibold">Expert</th>}
                  <th className="px-3 py-2 font-semibold">Última mensagem</th>
                  <th className="px-3 py-2 text-right font-semibold">Quando</th>
                </tr>
              </thead>
              <tbody>
                {list.data.leads.map((l) => (
                  <tr key={l.id} onClick={() => setOpen(l.id)} className="cursor-pointer border-b border-line last:border-0 hover:bg-muted/50">
                    <td className="px-3 py-2">
                      <button type="button" className="text-left font-semibold hover:text-primary" onClick={() => setOpen(l.id)}>
                        {l.name}
                      </button>
                      <p className="text-xs text-muted-fg">{l.phoneLabel}</p>
                    </td>
                    <td className="px-3 py-2">
                      <Badge tone={stageTone(l.stage)}>{stageLabel(l.stage)}</Badge> {l.estagio && <Badge>{l.estagio}</Badge>}
                    </td>
                    {expert === 'all' && <td className="px-3 py-2 text-muted-fg">{expertName(l.expertId)}</td>}
                    <td className="max-w-72 truncate px-3 py-2 text-muted-fg">{l.lastMessagePreview}</td>
                    <td className="px-3 py-2 text-right text-xs tabular-nums text-subtle-fg">{shortWhen(l.lastMessageAt ?? l.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between border-t border-line px-3 py-2 text-xs text-muted-fg">
            <span>{num(list.data.total)} lead(s)</span>
            {pages > 1 && (
              <span className="flex items-center gap-2">
                <Button size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>
                  Anterior
                </Button>
                {page + 1} de {pages}
                <Button size="sm" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>
                  Próxima
                </Button>
              </span>
            )}
          </div>
        </Card>
      )}
      <LeadDrawer leadId={open} onClose={() => setOpen(null)} />
      <NewLeadModal open={newOpen} onClose={() => setNewOpen(false)} />
      <ImportModal open={importOpen} onClose={() => setImportOpen(false)} />
    </div>
  );
}
