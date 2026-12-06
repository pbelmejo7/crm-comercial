import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Ban,
  Check,
  CheckCheck,
  CircleDollarSign,
  CirclePause,
  CirclePlay,
  Clock,
  FileText,
  Flame,
  Hand,
  LoaderCircle,
  Pencil,
  Send,
  ShieldQuestion,
  Sparkles,
  Undo2,
  UserRound,
  Workflow,
  X,
} from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { api, mediaUrl, type FlowSummary, type LeadFull, type Message } from '../lib/api';
import { useApp } from '../lib/app';
import { dateTime, dayLabel, dateKey, ESTAGIO_LABEL, initials, PROFILE_LABEL, relative, time } from '../lib/format';
import { Badge, Button, clsx, ErrorBox, Field, IconButton, Input, Modal, Segmented, Select, Spinner, Textarea, useConfirm, useToast } from './ui';

const ORIGIN_LABEL: Record<string, string> = { celular: 'pelo celular', crm: 'pelo CRM', fluxo: 'fluxo automático', ia: 'IA', sistema: 'sistema' };

export function stageTone(stage: string): 'neutral' | 'blue' | 'green' | 'amber' | 'red' | 'violet' {
  if (stage === 'novo' || stage === 'atendimento') return 'amber';
  if (stage === 'cibelly' || stage === 'conversa') return 'violet';
  if (stage === 'ganho') return 'green';
  if (stage === 'fora') return 'red';
  if (stage === 'aluno' || stage === 'encerrado' || stage === 'pessoal') return 'neutral';
  return 'blue';
}

function StatusTicks({ status }: { status: string }) {
  if (status === 'queued' || status === 'pending') return <Clock className="size-3" aria-label="na fila" />;
  if (status === 'failed') return <X className="size-3 text-danger" aria-label="falhou" />;
  if (status === 'delivered') return <CheckCheck className="size-3.5" aria-label="entregue" />;
  if (status === 'read' || status === 'played') return <CheckCheck className="size-3.5 text-sky-500" aria-label="lida" />;
  return <Check className="size-3.5" aria-label="enviada" />;
}

function MediaReading({ m }: { m: Message }) {
  if (m.transcript) return <p className="mt-1 rounded-md bg-muted/70 px-2 py-1 text-xs text-muted-fg"><Sparkles className="mr-1 inline size-3" aria-hidden />Leitura da IA: {m.transcript}</p>;
  if (m.transcriptStatus === 'pending') return <p className="mt-1 text-xs text-subtle-fg">a IA está lendo…</p>;
  return null;
}

function Bubble({ m }: { m: Message }) {
  const out = m.direction === 'out';
  let content: ReactNode;
  if (m.type === 'audio' && m.mediaId) {
    content = (
      <div className="flex flex-col gap-1">
        <audio controls preload="none" src={mediaUrl(m.mediaId)} className="h-10 w-64 max-w-full" />
        {m.transcript ? (
          <p className="text-[13px] text-muted-fg italic">“{m.transcript}”</p>
        ) : m.transcriptStatus === 'pending' ? (
          <p className="text-xs text-subtle-fg">transcrevendo…</p>
        ) : null}
      </div>
    );
  } else if (m.type === 'image' && m.mediaId) {
    content = (
      <div>
        <a href={mediaUrl(m.mediaId)} target="_blank" rel="noreferrer">
          <img src={mediaUrl(m.mediaId)} alt={m.body ?? 'imagem'} className="max-h-72 rounded-md" loading="lazy" />
          {m.body && <p className="mt-1 whitespace-pre-wrap">{m.body}</p>}
        </a>
        <MediaReading m={m} />
      </div>
    );
  } else if (m.type === 'video' && m.mediaId) {
    content = <video controls preload="none" src={mediaUrl(m.mediaId)} className="max-h-72 rounded-md" />;
  } else if (m.type === 'document' && m.mediaId) {
    content = (
      <div>
        <a href={mediaUrl(m.mediaId)} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 font-medium text-primary underline-offset-2 hover:underline">
          <FileText className="size-4" aria-hidden /> {m.body ?? 'documento'}
        </a>
        <MediaReading m={m} />
      </div>
    );
  } else if (m.type === 'sticker') {
    content = <span className="text-subtle-fg">[figurinha]</span>;
  } else {
    content = <p className="whitespace-pre-wrap break-words">{m.body ?? <span className="text-subtle-fg">[{m.type}]</span>}</p>;
  }
  return (
    <div className={clsx('flex', out ? 'justify-end' : 'justify-start')}>
      <div className={clsx('max-w-[85%] rounded-xl px-3 py-1.5 text-sm shadow-card sm:max-w-[70%]', out ? 'rounded-br-sm bg-bubble-out' : 'rounded-bl-sm bg-card')}>
        {out && m.origin !== 'crm' && <p className="mb-0.5 text-[11px] font-semibold text-accent">{m.origin === 'celular' ? 'Equipe pelo celular' : ORIGIN_LABEL[m.origin]}</p>}
        {out && m.origin === 'crm' && m.sentByName && <p className="mb-0.5 text-[11px] font-semibold text-accent">{m.sentByName}</p>}
        {content}
        <div className="mt-0.5 flex items-center justify-end gap-1 text-[11px] text-subtle-fg">
          {time(m.at)}
          {out && <StatusTicks status={m.status} />}
        </div>
        {m.status === 'failed' && m.error && <p className="mt-0.5 text-[11px] text-danger">{m.error}</p>}
      </div>
    </div>
  );
}

function Chat({ leadId, blocked }: { leadId: string; blocked: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState('');
  const endRef = useRef<HTMLDivElement>(null);
  const msgs = useQuery({
    queryKey: ['messages', leadId],
    queryFn: () => api.get<{ messages: Message[] }>(`/leads/${leadId}/messages`),
    refetchInterval: 4_000,
  });
  const last = msgs.data?.messages.at(-1)?.id;
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [last]);

  const send = useMutation({
    mutationFn: (body: string) => api.post(`/leads/${leadId}/messages`, { text: body }),
    onSuccess: () => {
      setText('');
      void qc.invalidateQueries({ queryKey: ['messages', leadId] });
      void qc.invalidateQueries({ queryKey: ['lead', leadId] });
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'não enviou', 'error'),
  });

  const suggest = useMutation({
    mutationFn: () => api.post<{ suggestion: { id: string; text: string } }>(`/leads/${leadId}/suggest`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['lead', leadId] }),
    onError: (e) => toast(e instanceof Error ? e.message : 'IA indisponível', 'error'),
  });

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (text.trim() && !send.isPending) send.mutate(text.trim());
    }
  }

  const items = msgs.data?.messages ?? [];
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="chat-bg scroll-thin min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-5">
        {msgs.isLoading && <Spinner label="Carregando conversa" />}
        {!msgs.isLoading && items.length === 0 && <p className="py-10 text-center text-sm text-muted-fg">Nenhuma mensagem ainda.</p>}
        <div className="flex flex-col gap-1.5">
          {items.map((m, i) => {
            const newDay = i === 0 || dateKey(new Date(items[i - 1]!.at)) !== dateKey(new Date(m.at));
            return (
              <Fragment key={m.id}>
                {newDay && (
                  <div className="my-2 flex justify-center">
                    <span className="rounded-md bg-card/90 px-2 py-0.5 text-[11px] font-semibold text-muted-fg shadow-card">{dayLabel(m.at)}</span>
                  </div>
                )}
                <Bubble m={m} />
              </Fragment>
            );
          })}
        </div>
        <div ref={endRef} />
      </div>
      <SuggestionBar leadId={leadId} onUse={setText} />
      <div className="border-t border-line bg-card p-2 sm:p-3">
        {blocked ? (
          <p className="px-1 py-2 text-sm text-muted-fg">Este lead pediu para sair: o CRM não envia mais mensagens para ele.</p>
        ) : (
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) send.mutate(text.trim());
            }}
          >
            <IconButton label="Sugerir resposta com IA" onClick={() => suggest.mutate()} disabled={suggest.isPending}>
              {suggest.isPending ? <LoaderCircle className="size-4 animate-spin" /> : <Sparkles className="size-4" />}
            </IconButton>
            <Textarea
              aria-label="Mensagem"
              rows={1}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKey}
              placeholder="Mensagem"
              title="Enter envia; Shift+Enter quebra a linha"
              className="max-h-40 min-h-10 resize-none"
            />
            <Button type="submit" variant="accent" loading={send.isPending} disabled={!text.trim()} icon={<Send className="size-4" />} aria-label="Enviar">
              <span className="hidden sm:inline">Enviar</span>
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}

function SuggestionBar({ leadId, onUse }: { leadId: string; onUse: (t: string) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const lead = useQuery({ queryKey: ['lead', leadId], queryFn: () => api.get<LeadFull>(`/leads/${leadId}`) });
  const s = lead.data?.suggestions[0];
  const [draft, setDraft] = useState('');
  useEffect(() => setDraft(s?.text ?? ''), [s?.id, s?.text]);
  const done = () => {
    void qc.invalidateQueries({ queryKey: ['lead', leadId] });
    void qc.invalidateQueries({ queryKey: ['messages', leadId] });
  };
  const send = useMutation({ mutationFn: () => api.post(`/suggestions/${s!.id}/send`, { text: draft }), onSuccess: done, onError: (e) => toast(e instanceof Error ? e.message : 'não enviou', 'error') });
  const discard = useMutation({ mutationFn: () => api.post(`/suggestions/${s!.id}/discard`), onSuccess: done });
  if (!s) return null;
  return (
    <div className="border-t border-violet-200 bg-violet-50 px-3 py-2">
      <p className="mb-1 flex items-center gap-1 text-[11px] font-bold text-violet-700">
        <Sparkles className="size-3" /> Sugestão da IA · {relative(s.createdAt)}
      </p>
      <Textarea aria-label="Sugestão da IA" value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} className="bg-white" />
      <div className="mt-1.5 flex flex-wrap justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={() => discard.mutate()} loading={discard.isPending}>
          Descartar
        </Button>
        <Button
          size="sm"
          onClick={() => {
            onUse(draft);
            discard.mutate();
          }}
        >
          Editar na caixa
        </Button>
        <Button size="sm" variant="accent" onClick={() => send.mutate()} loading={send.isPending} disabled={!draft.trim()}>
          Enviar
        </Button>
      </div>
    </div>
  );
}

function SendFlowModal({ open, onClose, leadId, expertId }: { open: boolean; onClose: () => void; leadId: string; expertId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const flows = useQuery({ queryKey: ['flows', expertId], queryFn: () => api.get<{ flows: FlowSummary[] }>(`/flows?expert=${expertId}`), enabled: open });
  const [code, setCode] = useState('');
  const m = useMutation({
    mutationFn: () => api.post(`/leads/${leadId}/action`, { action: 'enviar_fluxo', flowCode: code }),
    onSuccess: () => {
      toast('Fluxo na fila: sai em instantes');
      void qc.invalidateQueries({ queryKey: ['lead', leadId] });
      onClose();
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'não deu certo', 'error'),
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Enviar um fluxo agora"
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" disabled={!code} loading={m.isPending} onClick={() => m.mutate()}>
            Enviar fluxo
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-muted-fg">O fluxo sai pelo chip do lead, mesmo fora da cadência. Fluxo que já foi para este lead não sai de novo.</p>
      {flows.isLoading ? (
        <Spinner />
      ) : (
        <ul className="flex flex-col gap-1">
          {(flows.data?.flows ?? [])
            .filter((f) => f.active)
            .map((f) => (
              <li key={f.id}>
                <label className={clsx('flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm', code === f.code ? 'border-primary bg-primary-soft' : 'border-line hover:bg-muted')}>
                  <input type="radio" name="flow" value={f.code} checked={code === f.code} onChange={() => setCode(f.code)} className="accent-primary" />
                  <span className="font-mono text-xs font-bold text-muted-fg">{f.code}</span>
                  <span className="flex-1 font-medium">{f.name}</span>
                  <span className="text-xs text-subtle-fg">{f.usage}</span>
                </label>
              </li>
            ))}
        </ul>
      )}
    </Modal>
  );
}

function EditLeadModal({ open, onClose, data }: { open: boolean; onClose: () => void; data: LeadFull }) {
  const qc = useQueryClient();
  const toast = useToast();
  const l = data.lead;
  const [name, setName] = useState(l.rawName ?? '');
  const [profile, setProfile] = useState(l.profile ?? '');
  const [estagio, setEstagio] = useState(l.estagio ?? '');
  const [notes, setNotes] = useState(l.notes ?? '');
  const m = useMutation({
    mutationFn: () => api.patch(`/leads/${l.id}`, { name: name.trim() || null, profile: profile || null, estagio: estagio || null, notes: notes || null }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['lead', l.id] });
      onClose();
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'não salvou', 'error'),
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Editar lead"
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>
            Salvar
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Nome" hint={l.pushName ? `Nome no WhatsApp: ${l.pushName}` : undefined}>
          {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Perfil" hint="Decide o fluxo do D1">
            {(id) => (
              <Select id={id} value={profile} onChange={(e) => setProfile(e.target.value)}>
                <option value="">Não sei</option>
                <option value="nunca_vendeu">Nunca vendeu</option>
                <option value="ja_vende">Já vende</option>
              </Select>
            )}
          </Field>
          <Field label="Estágio">
            {(id) => (
              <Select id={id} value={estagio} onChange={(e) => setEstagio(e.target.value)}>
                <option value="">—</option>
                {Object.entries(ESTAGIO_LABEL).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        <Field label="Anotações">{(id) => <Textarea id={id} rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
      </div>
    </Modal>
  );
}

function Details({ data, onChanged }: { data: LeadFull; onChanged: () => void }) {
  const { stageLabel, expertName, can } = useApp();
  const toast = useToast();
  const confirm = useConfirm();
  const [flowOpen, setFlowOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const l = data.lead;
  const act = useMutation({
    mutationFn: (action: string) => api.post(`/leads/${l.id}/action`, { action }),
    onSuccess: onChanged,
    onError: (e) => toast(e instanceof Error ? e.message : 'não deu certo', 'error'),
  });
  const closed = ['ganho', 'aluno', 'fora', 'pessoal'].includes(l.stage);
  const owner = can('admin', 'dono');

  async function run(action: string, ask?: { title: string; body: string; confirm: string; danger?: boolean }) {
    if (ask && !(await confirm(ask))) return;
    act.mutate(action);
  }

  const upcoming = data.runs.filter((r) => ['scheduled', 'awaiting_approval', 'sending'].includes(r.status));

  return (
    <div className="flex flex-col gap-4 p-4">
      {l.hotAt && (
        <p className="flex items-start gap-2 rounded-xl border border-warn/40 bg-warn-soft p-3 text-sm">
          <Flame className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
          <span>
            <strong>Lead quente</strong> {relative(l.hotAt)}: {l.hotReason ?? 'quer comprar'}. A IA não responde sozinha até alguém pegar o lead ou passar o tempo de espera.
          </span>
        </p>
      )}
      <section aria-label="Ações" className="grid grid-cols-2 gap-2">
        {l.stage !== 'cibelly' ? (
          <Button variant="primary" icon={<Hand className="size-4" />} onClick={() => run('pegar')} disabled={closed && !owner}>
            Pegar o lead
          </Button>
        ) : (
          <Button icon={<Undo2 className="size-4" />} onClick={() => run('soltar')}>
            Devolver à cadência
          </Button>
        )}
        <Button variant="accent" icon={<CircleDollarSign className="size-4" />} disabled={l.stage === 'ganho'} onClick={() => run('comprou', { title: 'Marcar como venda?', body: 'O lead sai do funil e para de receber mensagens automáticas.', confirm: 'Comprou' })}>
          Comprou
        </Button>
        <Button icon={<Workflow className="size-4" />} onClick={() => setFlowOpen(true)} disabled={l.stage === 'fora'}>
          Enviar fluxo
        </Button>
        <Button onClick={() => run('objecao')} disabled={closed} title="Marca E4 e manda para o D2 (preço) hoje">
          Objeção → D2
        </Button>
        <Button icon={<ShieldQuestion className="size-4" />} disabled={l.stage === 'aluno'} onClick={() => run('aluno', { title: 'É aluno ou suporte?', body: 'O lead sai do comercial e não recebe mais vendas.', confirm: 'É aluno' })}>
          Aluno/suporte
        </Button>
        <Button icon={<UserRound className="size-4" />} disabled={l.stage === 'pessoal'} onClick={() => run('pessoal', { title: 'É um contato pessoal?', body: 'Família, amigo, fornecedor: sai do comercial e nada automático vai para ele.', confirm: 'É pessoal' })}>
          Pessoal
        </Button>
        {l.aiPaused ? (
          <Button icon={<CirclePlay className="size-4" />} onClick={() => run('retomar_ia')} title="A IA volta a ler e responder este lead">
            Retomar IA
          </Button>
        ) : (
          <Button icon={<CirclePause className="size-4" />} onClick={() => run('pausar_ia')} title="A IA para de sugerir e de responder este lead (continua lendo para pegar quem quer sair ou comprou)">
            Pausar IA
          </Button>
        )}
        <Button variant="danger" icon={<Ban className="size-4" />} disabled={l.stage === 'fora'} onClick={() => run('parar', { title: 'Parar de enviar mensagens?', body: 'O lead vai para "Saiu" e recebe a mensagem de despedida (se estiver ligada).', confirm: 'Parar', danger: true })}>
          Pediu para sair
        </Button>
        {(closed || l.stage === 'encerrado' || l.stage === 'conversa') && (owner || l.stage !== 'fora') && (
          <Button className="col-span-2" onClick={() => run('cadencia', { title: 'Recomeçar a cadência?', body: 'O lead volta para o D0 (amanhã às 10h).', confirm: 'Recomeçar' })}>
            Recomeçar cadência (D0)
          </Button>
        )}
      </section>

      <section aria-label="Dados do lead" className="rounded-xl border border-line bg-card p-3 text-sm">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="font-bold">Dados</h3>
          <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setEditOpen(true)}>
            Editar
          </Button>
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
          <dt className="text-subtle-fg">Expert</dt>
          <dd>{expertName(l.expertId)}{l.instanceLabel ? ` · chip ${l.instanceLabel}` : ''}</dd>
          <dt className="text-subtle-fg">Etapa</dt>
          <dd>{stageLabel(l.stage)}{l.resumeStage && l.stage !== l.resumeStage ? ` (volta para ${stageLabel(l.resumeStage)})` : ''}</dd>
          <dt className="text-subtle-fg">Estágio</dt>
          <dd>{l.estagio ? ESTAGIO_LABEL[l.estagio] : '—'}</dd>
          <dt className="text-subtle-fg">Perfil</dt>
          <dd>{l.profile ? PROFILE_LABEL[l.profile] : 'não sei'}</dd>
          <dt className="text-subtle-fg">Próximo toque</dt>
          <dd>{l.nextTouchAt ? `${dateTime(l.nextTouchAt)} (${relative(l.nextTouchAt)})` : '—'}</dd>
          <dt className="text-subtle-fg">Chegou</dt>
          <dd>{dateTime(l.firstInboundAt ?? l.createdAt)}</dd>
          {l.assignedName && (
            <>
              <dt className="text-subtle-fg">Com</dt>
              <dd>{l.assignedName}</dd>
            </>
          )}
        </dl>
        {l.notes && <p className="mt-2 rounded-lg bg-muted p-2 whitespace-pre-wrap text-muted-fg">{l.notes}</p>}
      </section>

      {upcoming.length > 0 && (
        <section aria-label="Na fila" className="rounded-xl border border-line bg-card p-3 text-sm">
          <h3 className="mb-2 font-bold">Na fila</h3>
          <ul className="flex flex-col gap-1">
            {upcoming.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2">
                <span>
                  <span className="font-mono text-xs font-bold text-muted-fg">{r.flowCode}</span> {r.flowName}
                </span>
                <Badge tone={r.status === 'awaiting_approval' ? 'amber' : 'blue'}>{r.status === 'awaiting_approval' ? 'aguardando OK' : r.status === 'sending' ? 'enviando' : 'agendado'}</Badge>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label="Histórico" className="rounded-xl border border-line bg-card p-3 text-sm">
        <h3 className="mb-2 font-bold">Histórico</h3>
        <ol className="flex flex-col gap-2">
          {data.events.slice(0, 60).map((e) => (
            <li key={e.id} className="grid grid-cols-[auto_1fr] gap-2">
              <span className="pt-0.5 text-[11px] tabular-nums text-subtle-fg">{dateTime(e.at)}</span>
              <span>
                {e.kind === 'stage' ? (
                  <>
                    {e.from ? `${stageLabel(e.from)} → ` : ''}
                    <strong>{stageLabel(e.to)}</strong>
                    {e.detail ? <span className="text-muted-fg"> · {e.detail}</span> : null}
                  </>
                ) : (
                  <span className={clsx(e.kind === 'touch_skipped' || e.kind === 'touch_cancelled' ? 'text-subtle-fg' : 'text-fg')}>{e.detail ?? e.kind}</span>
                )}
                <span className="text-[11px] text-subtle-fg"> · {e.actor}</span>
              </span>
            </li>
          ))}
        </ol>
      </section>

      <SendFlowModal open={flowOpen} onClose={() => setFlowOpen(false)} leadId={l.id} expertId={l.expertId} />
      {editOpen && <EditLeadModal open onClose={() => setEditOpen(false)} data={data} />}
    </div>
  );
}

export function LeadPanel({ leadId, onClose, onBack }: { leadId: string; onClose?: () => void; onBack?: () => void }) {
  const qc = useQueryClient();
  const { stageLabel, expertName } = useApp();
  const [tab, setTab] = useState<'chat' | 'info'>('chat');
  const q = useQuery({ queryKey: ['lead', leadId], queryFn: () => api.get<LeadFull>(`/leads/${leadId}`), refetchInterval: 10_000 });
  const unread = q.data?.lead.unread ?? 0;
  useEffect(() => {
    if (unread > 0)
      void api.post(`/leads/${leadId}/read`).then(() => {
        void qc.invalidateQueries({ queryKey: ['conversations'] });
      });
  }, [leadId, unread, qc]);
  const refresh = useMemo(
    () => () => {
      void qc.invalidateQueries({ queryKey: ['lead', leadId] });
      void qc.invalidateQueries({ queryKey: ['board'] });
      void qc.invalidateQueries({ queryKey: ['conversations'] });
      void qc.invalidateQueries({ queryKey: ['queue'] });
    },
    [qc, leadId],
  );

  if (q.isLoading) return <Spinner />;
  if (!q.data) return <div className="p-4"><ErrorBox error={q.error} /></div>;
  const l = q.data.lead;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-3 border-b border-line bg-card px-3 py-2.5">
        {onBack && (
          <IconButton label="Voltar" onClick={onBack} className="lg:hidden">
            <ArrowLeft className="size-4" />
          </IconButton>
        )}
        <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary-soft text-sm font-bold text-primary-hover" aria-hidden>
          {initials(l.name)}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate font-bold">{l.name}</p>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-fg">
            <span>{l.phoneLabel}</span>
            <span aria-hidden>·</span>
            <span>{expertName(l.expertId)}</span>
            <Badge tone={stageTone(l.stage)}>{stageLabel(l.stage)}</Badge>
            {l.estagio && <Badge>{l.estagio}</Badge>}
            {l.hotAt && (
              <Badge tone="red">
                <Flame className="size-3" aria-hidden /> quente
              </Badge>
            )}
            {l.aiPaused && <Badge>IA pausada</Badge>}
          </p>
        </div>
        {onClose && (
          <IconButton label="Fechar" onClick={onClose}>
            <X className="size-4" />
          </IconButton>
        )}
      </header>
      <div className="border-b border-line bg-card px-3 py-1.5 xl:hidden">
        <Segmented
          label="Seção"
          value={tab}
          onChange={setTab}
          size="sm"
          options={[
            { value: 'chat', label: 'Conversa' },
            { value: 'info', label: 'Ações e histórico' },
          ]}
        />
      </div>
      <div className="flex min-h-0 flex-1">
        <div className={clsx('min-h-0 min-w-0 flex-1', tab === 'chat' ? 'flex' : 'hidden xl:flex', 'flex-col')}>
          <Chat leadId={leadId} blocked={l.stage === 'fora'} />
        </div>
        <div className={clsx('scroll-thin min-h-0 w-full overflow-y-auto border-l border-line bg-bg xl:block xl:w-96 xl:shrink-0', tab === 'info' ? 'block' : 'hidden')}>
          <Details data={q.data} onChanged={refresh} />
        </div>
      </div>
    </div>
  );
}

export function LeadDrawer({ leadId, onClose }: { leadId: string | null; onClose: () => void }) {
  if (!leadId) return null;
  return (
    <DrawerShell onClose={onClose}>
      <LeadPanel leadId={leadId} onClose={onClose} />
    </DrawerShell>
  );
}

function DrawerShell({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const h = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/30" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside role="dialog" aria-modal="true" aria-label="Lead" className="flex h-full w-full max-w-6xl flex-col bg-bg shadow-pop">
        {children}
      </aside>
    </div>
  );
}
