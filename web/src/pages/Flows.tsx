import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Mic, Music, Plus, Repeat, Trash, Type, Upload } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Badge, Button, Card, clsx, Empty, ErrorBox, Field, IconButton, Input, Modal, PageHeader, Segmented, Select, Spinner, Textarea, Toggle, useConfirm, useToast } from '../components/ui';
import { api, mediaUrl, type Audio, type FlowStep, type FlowSummary, type RenderedStep } from '../lib/api';
import { useApp } from '../lib/app';
import { dateTime, relative } from '../lib/format';
import { FlowMap } from './FlowMap';

function useAudios(expertId: string) {
  return useQuery({ queryKey: ['audios', expertId], queryFn: () => api.get<{ audios: Audio[] }>(`/audios?expert=${expertId}`) });
}

function Preview({ flowId, steps }: { flowId: string; steps: FlowStep[] }) {
  const key = JSON.stringify(steps);
  const q = useQuery({
    queryKey: ['flow-preview', flowId, key],
    queryFn: () => api.post<{ steps: RenderedStep[]; missing: string[] }>(`/flows/${flowId}/preview`, {}),
  });
  return (
    <div className="chat-bg flex min-h-40 flex-col gap-1.5 rounded-xl p-3">
      <p className="mb-1 text-center text-[11px] font-semibold text-muted-fg">Como chega para a lead “Maria” (versão salva)</p>
      {q.isLoading && <Spinner />}
      {q.data?.missing.length ? <p className="text-xs font-semibold text-danger">Sem valor ainda: {q.data.missing.join(', ')}</p> : null}
      {q.data?.steps.map((s) => (
        <div key={s.position} className="ml-auto max-w-[90%] rounded-xl rounded-br-sm bg-bubble-out px-3 py-1.5 text-sm shadow-card">
          {s.kind === 'audio' ? (
            <span className="flex items-center gap-2">
              <Music className="size-4 text-accent" aria-hidden />
              {s.mediaId ? <audio controls preload="none" src={mediaUrl(s.mediaId)} className="h-9 w-52" /> : 'áudio'}
            </span>
          ) : (
            <p className="whitespace-pre-wrap">{s.text}</p>
          )}
        </div>
      ))}
    </div>
  );
}

function FlowEditor({ flow, onClose }: { flow: FlowSummary; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const audios = useAudios(flow.expertId);
  const q = useQuery({ queryKey: ['flow', flow.id], queryFn: () => api.get<{ flow: FlowSummary; steps: FlowStep[]; variables: string[] }>(`/flows/${flow.id}`) });
  const [name, setName] = useState(flow.name);
  const [active, setActive] = useState(flow.active);
  const [steps, setSteps] = useState<FlowStep[] | null>(null);
  useEffect(() => {
    if (q.data && steps === null) setSteps(q.data.steps.map((s) => ({ kind: s.kind, body: s.body ?? '', audioId: s.audioId ?? null, delaySeconds: s.delaySeconds })));
  }, [q.data, steps]);
  const save = useMutation({
    mutationFn: () =>
      api.put(`/flows/${flow.id}`, {
        name,
        active,
        steps: (steps ?? []).map((s) => (s.kind === 'text' ? { kind: 'text', body: s.body ?? '', delaySeconds: s.delaySeconds } : { kind: 'audio', audioId: s.audioId, delaySeconds: s.delaySeconds })),
      }),
    onSuccess: () => {
      toast('Fluxo salvo');
      void qc.invalidateQueries({ queryKey: ['flows'] });
      void qc.invalidateQueries({ queryKey: ['flow', flow.id] });
      void qc.invalidateQueries({ queryKey: ['flow-preview', flow.id] });
      onClose();
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'não salvou', 'error'),
  });
  const update = (i: number, patch: Partial<FlowStep>) => setSteps((s) => (s ?? []).map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i: number, d: -1 | 1) =>
    setSteps((s) => {
      const a = [...(s ?? [])];
      const j = i + d;
      if (j < 0 || j >= a.length) return a;
      [a[i], a[j]] = [a[j]!, a[i]!];
      return a;
    });
  const valid = (steps ?? []).every((s) => (s.kind === 'text' ? !!s.body?.trim() : !!s.audioId));

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={`Fluxo ${flow.code} · ${flow.name}`}
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" loading={save.isPending} disabled={!valid || !name.trim()} onClick={() => save.mutate()}>
            Salvar fluxo
          </Button>
        </>
      }
    >
      {!steps ? (
        <Spinner />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[1fr_300px]">
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Nome" className="min-w-48 flex-1">
                {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} />}
              </Field>
              <label className="flex items-center gap-2 pb-2 text-sm font-medium">
                <Toggle checked={active} onChange={setActive} label="Fluxo ativo" /> {active ? 'Ativo' : 'Desligado'}
              </label>
            </div>
            <p className="text-xs text-muted-fg">
              Uso: {flow.usage || '—'}. Cada bloco é uma mensagem separada no WhatsApp. Variáveis entre colchetes: [NOME] e [LINK] o sistema preenche; as outras vêm de “Variáveis da semana”.
              {flow.recurring && ' Fluxo ↻: ao salvar (ou mudar as variáveis que ele usa), vira uma edição nova e pode sair de novo para quem já recebeu.'}
            </p>
            <ol className="flex flex-col gap-2">
              {steps.map((s, i) => (
                <li key={i} className="rounded-xl border border-line bg-card p-2.5">
                  <div className="mb-2 flex items-center gap-2">
                    <span className="text-xs font-bold text-muted-fg">Bloco {i + 1}</span>
                    <Badge tone={s.kind === 'audio' ? 'violet' : 'neutral'}>{s.kind === 'audio' ? 'áudio' : 'texto'}</Badge>
                    <div className="flex-1" />
                    <label className="flex items-center gap-1 text-xs text-muted-fg">
                      espera
                      <Input
                        type="number"
                        min={0}
                        max={120}
                        value={s.delaySeconds}
                        onChange={(e) => update(i, { delaySeconds: Math.max(0, Math.min(120, Number(e.target.value) || 0)) })}
                        className="h-8 w-16 px-2"
                        aria-label={`Espera antes do bloco ${i + 1} (segundos)`}
                      />
                      s
                    </label>
                    <IconButton label="Subir" onClick={() => move(i, -1)} disabled={i === 0}>
                      <ArrowUp className="size-4" />
                    </IconButton>
                    <IconButton label="Descer" onClick={() => move(i, 1)} disabled={i === steps.length - 1}>
                      <ArrowDown className="size-4" />
                    </IconButton>
                    <IconButton label="Apagar bloco" onClick={() => setSteps(steps.filter((_, j) => j !== i))} className="hover:text-danger">
                      <Trash className="size-4" />
                    </IconButton>
                  </div>
                  {s.kind === 'text' ? (
                    <Textarea aria-label={`Texto do bloco ${i + 1}`} rows={3} value={s.body ?? ''} onChange={(e) => update(i, { body: e.target.value })} />
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <Select aria-label={`Áudio do bloco ${i + 1}`} value={s.audioId ?? ''} onChange={(e) => update(i, { audioId: e.target.value || null })} className="max-w-64">
                        <option value="">Escolha o áudio</option>
                        {audios.data?.audios.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                            {a.seconds ? ` (${Math.round(a.seconds)}s)` : ''}
                          </option>
                        ))}
                      </Select>
                      {s.audioId && audios.data && (
                        <audio controls preload="none" src={mediaUrl(audios.data.audios.find((a) => a.id === s.audioId)?.mediaId ?? '')} className="h-9 w-56" />
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ol>
            <div className="flex gap-2">
              <Button size="sm" icon={<Type className="size-4" />} onClick={() => setSteps([...steps, { kind: 'text', body: '', delaySeconds: 4 }])} disabled={steps.length >= 12}>
                Texto
              </Button>
              <Button size="sm" icon={<Mic className="size-4" />} onClick={() => setSteps([...steps, { kind: 'audio', audioId: null, delaySeconds: 4 }])} disabled={steps.length >= 12}>
                Áudio
              </Button>
            </div>
          </div>
          <Preview flowId={flow.id} steps={q.data?.steps ?? []} />
        </div>
      )}
    </Modal>
  );
}

function FlowsTab({ expertId }: { expertId: string }) {
  const { can } = useApp();
  const q = useQuery({ queryKey: ['flows', expertId], queryFn: () => api.get<{ flows: FlowSummary[] }>(`/flows?expert=${expertId}`) });
  const [editing, setEditing] = useState<FlowSummary | null>(null);
  if (q.isLoading) return <Spinner />;
  if (!q.data) return <ErrorBox error={q.error} />;
  return (
    <>
      <Card className="overflow-hidden">
        <ul>
          {q.data.flows.map((f) => (
            <li key={f.id} className="border-b border-line last:border-0">
              <button
                type="button"
                onClick={() => can('admin', 'dono') && setEditing(f)}
                className="flex w-full flex-wrap items-center gap-3 px-3 py-2.5 text-left hover:bg-muted/50 disabled:cursor-default"
                disabled={!can('admin', 'dono')}
              >
                <span className="w-8 rounded-md bg-muted py-0.5 text-center font-mono text-xs font-bold">{f.code}</span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5 text-sm font-semibold">
                    {f.name}
                    {f.recurring && <Repeat className="size-3.5 text-subtle-fg" aria-label="recorrente" />}
                  </span>
                  <span className="block text-xs text-muted-fg">{f.usage}</span>
                </span>
                <span className="flex flex-wrap items-center gap-1">
                  {f.needsReview && <Badge tone="amber">revisar</Badge>}
                  {!f.active && <Badge tone="red">desligado</Badge>}
                  <Badge>{f.steps} bloco(s)</Badge>
                  {f.audios > 0 && <Badge tone="violet">{f.audios} áudio</Badge>}
                  <Badge tone="green">{f.sent} enviados</Badge>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </Card>
      {editing && <FlowEditor flow={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function MapTab({ expertId }: { expertId: string }) {
  const { can } = useApp();
  const [editing, setEditing] = useState<FlowSummary | null>(null);
  return (
    <>
      <FlowMap expertId={expertId} onOpen={can('admin', 'dono') ? setEditing : undefined} />
      {editing && <FlowEditor flow={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

interface VariableRow {
  key: string;
  value: string;
  updatedAt: string | null;
  updatedBy: string | null;
  flows: string[];
}

function VariablesTab({ expertId }: { expertId: string }) {
  const { can } = useApp();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['variables', expertId], queryFn: () => api.get<{ variables: VariableRow[] }>(`/variables?expert=${expertId}`) });
  const [values, setValues] = useState<Record<string, string>>({});
  useEffect(() => {
    if (q.data) setValues(Object.fromEntries(q.data.variables.map((v) => [v.key, v.value])));
  }, [q.data]);
  const dirty = useMemo(() => q.data?.variables.some((v) => (values[v.key] ?? '') !== v.value) ?? false, [q.data, values]);
  const save = useMutation({
    mutationFn: () => api.put<{ changed: string[] }>('/variables', { expertId, values }),
    onSuccess: (r) => {
      toast(r.changed.length ? `Salvo: ${r.changed.join(', ')}` : 'Nada mudou');
      void qc.invalidateQueries({ queryKey: ['variables', expertId] });
      void qc.invalidateQueries({ queryKey: ['flows'] });
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'não salvou', 'error'),
  });
  if (q.isLoading) return <Spinner />;
  if (!q.data) return <ErrorBox error={q.error} />;
  const empty = q.data.variables.filter((v) => !v.value.trim());
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <Card className="p-4">
        <p className="mb-3 text-sm text-muted-fg">
          O que muda toda semana (live, aluno de exemplo, bônus). Fluxo que usa uma variável vazia <strong>não sai</strong> e abre um alerta.
          {empty.length > 0 && <span className="font-semibold text-warn"> Faltando agora: {empty.map((v) => v.key).join(', ')}.</span>}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {q.data.variables.map((v) => (
            <Field
              key={v.key}
              label={v.key}
              hint={`Usada em: ${v.flows.length ? v.flows.join(', ') : 'nenhum fluxo'}${v.updatedAt ? ` · mudou ${relative(v.updatedAt)}${v.updatedBy ? ` por ${v.updatedBy}` : ''}` : ''}`}
            >
              {(id) => (
                <Input
                  id={id}
                  value={values[v.key] ?? ''}
                  disabled={!can('admin', 'dono')}
                  onChange={(e) => setValues((x) => ({ ...x, [v.key]: e.target.value }))}
                  className={clsx(!(values[v.key] ?? '').trim() && 'border-amber-300 bg-warn-soft/40')}
                />
              )}
            </Field>
          ))}
        </div>
        {can('admin', 'dono') && (
          <div className="mt-4 flex justify-end">
            <Button type="submit" variant="primary" loading={save.isPending} disabled={!dirty}>
              Salvar variáveis
            </Button>
          </div>
        )}
      </Card>
    </form>
  );
}

function AudiosTab({ expertId }: { expertId: string }) {
  const { can } = useApp();
  const qc = useQueryClient();
  const toast = useToast();
  const confirm = useConfirm();
  const q = useAudios(expertId);
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const upload = useMutation({
    mutationFn: async () => {
      const form = new FormData();
      form.set('file', file!);
      form.set('name', name.trim());
      form.set('expertId', expertId);
      const seconds = await new Promise<number>((resolve) => {
        const a = document.createElement('audio');
        a.preload = 'metadata';
        a.onloadedmetadata = () => resolve(Number.isFinite(a.duration) ? a.duration : 0);
        a.onerror = () => resolve(0);
        a.src = URL.createObjectURL(file!);
      });
      if (seconds) form.set('seconds', String(seconds));
      return api.upload('/audios', form);
    },
    onSuccess: () => {
      toast('Áudio enviado');
      setFile(null);
      setName('');
      void qc.invalidateQueries({ queryKey: ['audios', expertId] });
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'não enviou', 'error'),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/audios/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['audios', expertId] }),
    onError: (e) => toast(e instanceof Error ? e.message : 'não apagou', 'error'),
  });
  if (q.isLoading) return <Spinner />;
  if (!q.data) return <ErrorBox error={q.error} />;
  return (
    <div className="flex flex-col gap-3">
      {can('admin', 'dono') && (
        <Card className="p-4">
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (file && name.trim()) upload.mutate();
            }}
          >
            <Field label="Arquivo de áudio" hint="ogg/opus, mp3 ou m4a, até 16 MB" className="min-w-56 flex-1">
              {(id) => (
                <Input
                  id={id}
                  type="file"
                  accept="audio/*,.opus,.ogg"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setFile(f);
                    if (f && !name) setName(f.name.replace(/\.[^.]+$/, ''));
                  }}
                  className="py-1.5"
                />
              )}
            </Field>
            <Field label="Nome" className="min-w-40 flex-1">
              {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} placeholder="ex.: 00 boas-vindas" />}
            </Field>
            <Button type="submit" variant="primary" icon={<Upload className="size-4" />} loading={upload.isPending} disabled={!file || !name.trim()}>
              Enviar
            </Button>
          </form>
        </Card>
      )}
      {q.data.audios.length === 0 ? (
        <Empty icon={<Music className="size-8" />} title="Nenhum áudio" />
      ) : (
        <Card className="overflow-hidden">
          <ul>
            {q.data.audios.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-3 border-b border-line px-3 py-2.5 last:border-0">
                <span className="min-w-32 flex-1">
                  <span className="block text-sm font-semibold">{a.name}</span>
                  <span className="block text-xs text-muted-fg">
                    {a.seconds ? `${Math.round(a.seconds)}s · ` : ''}
                    {a.usedIn.length ? `no fluxo ${a.usedIn.join(', ')}` : 'não usado em fluxo'} · {dateTime(a.createdAt)}
                  </span>
                </span>
                <audio controls preload="none" src={mediaUrl(a.mediaId)} className="h-9 w-64 max-w-full" />
                {can('admin', 'dono') && (
                  <IconButton
                    label={`Apagar ${a.name}`}
                    className="hover:text-danger"
                    disabled={a.usedIn.length > 0}
                    onClick={async () => {
                      if (await confirm({ title: 'Apagar áudio?', body: `“${a.name}” sai da biblioteca.`, confirm: 'Apagar', danger: true })) remove.mutate(a.id);
                    }}
                  >
                    <Trash className="size-4" />
                  </IconButton>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

export function FlowsPage() {
  const { meta, expert } = useApp();
  const [local, setLocal] = useState(expert !== 'all' ? expert : (meta.experts[0]?.id ?? ''));
  useEffect(() => {
    if (expert !== 'all') setLocal(expert);
  }, [expert]);
  const [tab, setTab] = useState<'map' | 'flows' | 'vars' | 'audios'>('map');
  return (
    <div className={clsx('mx-auto p-4 sm:p-6', tab === 'map' ? 'max-w-6xl' : 'max-w-5xl')}>
      <PageHeader
        title="Fluxos"
        description="As mensagens de cada etapa. O texto é o mesmo nos dois números; muda o link e o áudio de cada expert."
        actions={
          <Segmented label="Expert do fluxo" value={local} onChange={setLocal} size="sm" options={meta.experts.map((e) => ({ value: e.id, label: e.name }))} />
        }
      />
      <div className="mb-3">
        <Segmented
          label="Seção"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'map', label: 'Mapa das cadências' },
            { value: 'flows', label: 'Fluxos' },
            { value: 'vars', label: 'Variáveis da semana' },
            { value: 'audios', label: 'Áudios' },
          ]}
        />
      </div>
      {!local ? (
        <Empty title="Nenhum expert cadastrado" />
      ) : tab === 'map' ? (
        <MapTab expertId={local} />
      ) : tab === 'flows' ? (
        <FlowsTab expertId={local} />
      ) : tab === 'vars' ? (
        <VariablesTab expertId={local} />
      ) : (
        <AudiosTab expertId={local} />
      )}
      <p className="mt-4 flex items-center gap-1.5 text-xs text-subtle-fg">
        <Plus className="size-3" aria-hidden /> Fluxo novo é criado pelas copies (seed). Peça para incluir quando precisar de um código novo.
      </p>
    </div>
  );
}
