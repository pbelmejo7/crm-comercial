import { useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  Ban,
  BadgeCheck,
  Clock,
  Flame,
  GraduationCap,
  Hourglass,
  Inbox,
  ListChecks,
  LogOut,
  MessageCircle,
  Repeat,
  Route,
  Sparkles,
  UserRound,
  Zap,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge, Card, clsx, ErrorBox, Spinner } from '../components/ui';
import { api, type FlowSummary, type Instance } from '../lib/api';
import { useApp } from '../lib/app';

type TrackKey = 'cadencia' | 'reativacao' | 'nutricao';

interface MapTouch {
  key: string;
  day: number;
  flows: { code: string; when: string | null }[];
}

interface FlowMapData {
  tracks: Record<TrackKey, MapTouch[]>;
  timing: {
    sendMode: 'off' | 'approval' | 'live';
    windowStart: string;
    windowEnd: string;
    cadenceTime: string;
    spreadMinutes: number;
    minGapHours: number;
    firstFlowDelaySeconds: number;
    firstFlowMaxAgeMinutes: number;
    hotWindowMinutes: number;
    conversaStallHours: number;
    autoReactivation: boolean;
    reactivationAfterDays: number;
    aiDebounceSeconds: number;
    hotHandoffMinutes: number;
    teamTakeoverMinutes: number;
    studentAckMinutes: number;
  };
}

const SEND_MODE: Record<FlowMapData['timing']['sendMode'], string> = { off: 'desligados', approval: 'com aprovação', live: 'automáticos' };

function seconds(s: number): string {
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m}min${String(s % 60).padStart(2, '0')}` : `${m} min`;
}

function minutes(m: number): string {
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}` : `${m / 60}h`;
}

const clock = (hhmm: string) => (hhmm.endsWith(':00') ? `${Number(hhmm.slice(0, 2))}h` : hhmm.replace(':', 'h'));
const days = (d: number) => `+${d} ${d === 1 ? 'dia' : 'dias'}`;

type Stripe = 'main' | 'detour' | 'system' | 'end';
const STRIPE: Record<Stripe, string> = {
  main: 'border-t-accent',
  detour: 'border-t-warn',
  system: 'border-t-primary',
  end: 'border-t-line',
};

function Node({ tag, title, info, stripe = 'main', children }: { tag?: string; title: string; info?: ReactNode; stripe?: Stripe; children?: ReactNode }) {
  return (
    <div className={clsx('flex w-40 flex-col rounded-xl border border-t-[3px] border-line bg-card p-2.5 shadow-card', STRIPE[stripe])}>
      <p className="flex items-baseline gap-1.5">
        {tag && <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] font-bold">{tag}</span>}
        <span className="text-sm leading-tight font-semibold">{title}</span>
      </p>
      {info && <p className="mt-1 text-[11px] leading-snug text-muted-fg">{info}</p>}
      {children && <div className="mt-2 flex flex-col gap-1.5">{children}</div>}
    </div>
  );
}

function Arrow({ label }: { label?: string }) {
  return (
    <span className="flex w-12 shrink-0 flex-col items-center justify-center gap-0.5 px-1 text-center text-[10px] leading-tight font-semibold text-subtle-fg">
      {label}
      <ArrowRight className="size-4" aria-hidden />
    </span>
  );
}

/** Linha do fluxograma: cada etapa leva a seta que chega nela, então a quebra de linha continua legível. */
function Row({ items }: { items: { id: string; link?: string; node: ReactNode }[] }) {
  return (
    <ol className="flex flex-wrap items-stretch gap-y-3">
      {items.map((it, i) => (
        <li key={it.id} className="flex items-stretch">
          {i > 0 && <Arrow label={it.link} />}
          {it.node}
        </li>
      ))}
    </ol>
  );
}

function FlowChip({ code, when, flow, onOpen }: { code: string; when: string | null; flow: FlowSummary | undefined; onOpen?: (f: FlowSummary) => void }) {
  const body = (
    <>
      {when && <span className="block text-[10px] font-semibold tracking-wide text-subtle-fg uppercase">{when}</span>}
      <span className="flex items-start gap-1.5">
        <span className="font-mono text-[11px] font-bold">{code}</span>
        <span className="min-w-0 flex-1 text-xs leading-tight">{flow ? flow.name : 'fluxo não cadastrado'}</span>
        {flow?.recurring && <Repeat className="mt-0.5 size-3 shrink-0 text-subtle-fg" aria-label="recorrente" />}
      </span>
      {flow && (flow.needsReview || !flow.active) && (
        <span className="mt-1 flex flex-wrap gap-1">
          {flow.needsReview && <Badge tone="amber">revisar · não sai</Badge>}
          {!flow.active && <Badge tone="red">desligado</Badge>}
        </span>
      )}
    </>
  );
  const cls = clsx(
    'block w-full rounded-lg border px-2 py-1.5 text-left',
    !flow ? 'border-danger/40 bg-danger-soft' : flow.needsReview ? 'border-warn/50 bg-warn-soft/60' : 'border-line bg-muted/50',
  );
  if (flow && onOpen) {
    return (
      <button type="button" title="Abrir o fluxo" onClick={() => onOpen(flow)} className={clsx(cls, 'transition-colors hover:border-primary/60 hover:bg-primary-soft')}>
        {body}
      </button>
    );
  }
  return <div className={cls}>{body}</div>;
}

function Lane({ icon, title, description, children }: { icon: ReactNode; title: string; description: ReactNode; children: ReactNode }) {
  return (
    <Card className="p-4">
      <section aria-label={title}>
        <header className="mb-3 flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-fg" aria-hidden>
            {icon}
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-bold">{title}</h2>
            <p className="text-xs text-muted-fg">{description}</p>
          </div>
        </header>
        {children}
      </section>
    </Card>
  );
}

function Note({ tone = 'detour', children }: { tone?: 'detour' | 'info'; children: ReactNode }) {
  return (
    <li className={clsx('flex gap-2 rounded-lg px-2.5 py-1.5 text-xs', tone === 'detour' ? 'bg-warn-soft text-fg' : 'bg-muted text-muted-fg')}>
      <span aria-hidden className={clsx('mt-1.5 size-1.5 shrink-0 rounded-full', tone === 'detour' ? 'bg-warn' : 'bg-subtle-fg')} />
      <span>{children}</span>
    </li>
  );
}

export function FlowMap({ expertId, onOpen }: { expertId: string; onOpen?: (f: FlowSummary) => void }) {
  const { stageLabel } = useApp();
  const map = useQuery({ queryKey: ['flow-map'], queryFn: () => api.get<FlowMapData>('/flow-map') });
  const flows = useQuery({ queryKey: ['flows', expertId], queryFn: () => api.get<{ flows: FlowSummary[] }>(`/flows?expert=${expertId}`) });
  const chips = useQuery({ queryKey: ['instances'], queryFn: () => api.get<{ instances: Instance[] }>('/instances') });
  if (map.isLoading || flows.isLoading) return <Spinner />;
  if (!map.data || !flows.data) return <ErrorBox error={map.error ?? flows.error} />;

  const t = map.data.timing;
  const byCode = new Map(flows.data.flows.map((f) => [f.code, f]));
  const chip = (code: string, when: string | null = null) => <FlowChip key={`${code}-${when}`} code={code} when={when} flow={byCode.get(code)} onOpen={onOpen} />;
  const touchTime = `${clock(t.cadenceTime)} ± ${t.spreadMinutes} min`;
  const recurring = flows.data.flows.filter((f) => f.recurring).map((f) => f.code);
  const myChips = (chips.data?.instances ?? []).filter((i) => i.expertId === expertId);

  const touchRow = (track: TrackKey, info: (touch: MapTouch, i: number) => ReactNode, end: { id: string; title: string; info: string }) => {
    const touches = map.data.tracks[track];
    return (
      <Row
        items={[
          ...touches.map((touch, i) => ({
            id: touch.key,
            link: i > 0 ? days(touch.day - touches[i - 1]!.day) : undefined,
            node: (
              <Node tag={touch.key === 'r_fim' ? 'FIM' : touch.key.toUpperCase()} title={track === 'nutricao' ? `Nutrição ${touch.key.slice(1)}` : stageLabel(touch.key).replace(/^[DR]\d · /, '')} info={info(touch, i)}>
                {touch.flows.length ? touch.flows.map((f) => chip(f.code, f.when)) : <span className="text-[11px] text-subtle-fg italic">sem mensagem: só marca o tempo</span>}
              </Node>
            ),
          })),
          { id: end.id, node: <Node title={end.title} info={end.info} stripe="end" /> },
        ]}
      />
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-fg">
        <span>Como o lead anda do primeiro “oi” até a venda. {onOpen ? 'Clique num fluxo para abrir.' : ''}</span>
        <span className="flex items-center gap-1.5">
          <span className="h-1 w-4 rounded bg-accent" aria-hidden /> caminho principal
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-1 w-4 rounded bg-warn" aria-hidden /> desvio
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-1 w-4 rounded bg-primary" aria-hidden /> Atendente IA e Cibelly
        </span>
        <Badge tone={t.sendMode === 'live' ? 'green' : t.sendMode === 'approval' ? 'amber' : 'red'}>Envios {SEND_MODE[t.sendMode]}</Badge>
      </div>

      <Lane icon={<MessageCircle className="size-5" />} title="1. Entrada" description="Lead que escreve no WhatsApp depois da live.">
        <Row
          items={[
            { id: 'chega', node: <Node title="Lead escreve" info="Vira lead novo na hora e entra na fila quente da Cibelly." stripe="main" /> },
            {
              id: 'ia',
              link: `${seconds(t.aiDebounceSeconds)} sem msg`,
              node: (
                <Node title="Atendente IA lê" stripe="system" info="Texto, áudio, imagem e PDF. Separa aluno, contato pessoal, quem quer sair e quem está quente (ver Saídas)." />
              ),
            },
            {
              id: '00',
              link: seconds(t.firstFlowDelaySeconds),
              node: (
                <Node tag="00" title="1º contato" info={`Só sai se ninguém da equipe respondeu e o lead escreveu há menos de ${t.firstFlowMaxAgeMinutes} min.`}>
                  {chip('00')}
                </Node>
              ),
            },
            { id: 'atendimento', node: <Node title="1º atendimento" stripe="system" info={`${minutes(t.hotWindowMinutes)} na fila quente da Cibelly, o mais antigo primeiro.`} /> },
            {
              id: 'triagem',
              link: `depois de ${minutes(t.hotWindowMinutes)}`,
              node: <Node title="Triagem" info="E1: só mandou a 1ª mensagem. E2: respondeu e sumiu. Os dois vão para o D0 do dia seguinte." />,
            },
          ]}
        />
        <ul className="mt-3 flex flex-col gap-1.5">
          <Note>Ainda conversando no fim das {minutes(t.hotWindowMinutes)}: vai para Conversa ativa e entra na cadência quando a conversa parar.</Note>
        </ul>
      </Lane>

      <Lane
        icon={<Route className="size-5" />}
        title="2. Cadência D0–D7"
        description={`Um toque por dia de envio, às ${touchTime} (cada lead tem o seu horário). Toque que perde o dia é pulado, sem recuperar.`}
      >
        {touchRow('cadencia', (touch) => (touch.day === 0 ? 'dia seguinte à chegada' : `dia ${touch.day}`), {
          id: 'base',
          title: 'Encerrado',
          info: 'Vai para a base e pode entrar num lote de reativação.',
        })}
        <ul className="mt-3 flex flex-col gap-1.5">
          <Note>
            Respondeu: sai da cadência e vai para Conversa ativa. Parada {t.conversaStallHours}h, volta para o toque em que estava.
          </Note>
          <Note>Botão Objeção → D2 na conversa: o lead vai para o D2 (Preço) no mesmo dia. A IA só anota a objeção.</Note>
          <Note>Cibelly pegou o lead: a cadência para. Quando ela solta, volta para o toque em que estava.</Note>
        </ul>
      </Lane>

      <Lane
        icon={<Repeat className="size-5" />}
        title="3. Reativação"
        description={
          t.autoReactivation
            ? `Lote automático todo dia: quem está há ${t.reactivationAfterDays} dias no Encerrado sem conversa (uma vez por lead), em três grupos A, B e C.`
            : 'Lotes criados à mão na tela Reativação, em três grupos A, B e C.'
        }
      >
        {touchRow('reativacao', (touch) => `dia ${touch.day} do lote`, { id: 'nutricao', title: 'Nutrição', info: 'Segue para a trilha de nutrição.' })}
      </Lane>

      <Lane icon={<Hourglass className="size-5" />} title="4. Nutrição" description="Depois da reativação: um convite e depois só o tempo passando.">
        {touchRow('nutricao', (touch) => `dia ${touch.day}`, { id: 'volta', title: 'Volta para a base', info: 'Fim da trilha.' })}
      </Lane>

      <Lane icon={<LogOut className="size-5" />} title="5. Saídas, a qualquer momento" description="Valem em todas as etapas, lidas pela Atendente IA e pelas palavras da mensagem.">
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {[
            {
              icon: <BadgeCheck className="size-4" />,
              tone: 'green' as const,
              to: 'Ganho',
              when: 'Disse que comprou ou mandou comprovante',
              then: 'Para tudo e abre alerta para conferir na Applyfy.',
            },
            {
              icon: <Flame className="size-4" />,
              tone: 'amber' as const,
              to: 'Lead quente · Cibelly',
              when: 'Quer pagar, pergunta forma de pagamento ou pede uma pessoa',
              then: `Sobe na fila dela e ela recebe WhatsApp com o link. A IA fica quieta por ${minutes(t.hotHandoffMinutes)}; se ninguém pegar, volta a responder.`,
            },
            {
              icon: <GraduationCap className="size-4" />,
              tone: 'violet' as const,
              to: 'Aluno / suporte',
              when: 'Já é aluno ou fala de acesso, senha, reembolso',
              then: `Sai do comercial e o suporte recebe WhatsApp.${t.studentAckMinutes ? ` Sem resposta em ${t.studentAckMinutes} min, o aluno recebe um aviso.` : ''}`,
            },
            { icon: <Ban className="size-4" />, tone: 'red' as const, to: 'Saiu (opt-out)', when: 'Pediu para parar', then: 'Cancela tudo, manda a despedida e nunca mais recebe nada.' },
            { icon: <UserRound className="size-4" />, tone: 'neutral' as const, to: 'Pessoal', when: 'Família, amigo, fornecedor', then: 'Sai do comercial: nada automático vai para ele.' },
            {
              icon: <Sparkles className="size-4" />,
              tone: 'blue' as const,
              to: 'IA pausada',
              when: 'Equipe respondeu ou pausou a IA no lead',
              then: `A IA não responde sozinha por ${minutes(t.teamTakeoverMinutes)} depois da última mensagem da equipe, nem nunca no lead pausado.`,
            },
          ].map((x) => (
            <li key={x.to} className="rounded-lg border border-line p-2.5">
              <Badge tone={x.tone}>
                {x.icon}
                {x.to}
              </Badge>
              <p className="mt-1.5 text-xs font-semibold">{x.when}</p>
              <p className="mt-0.5 text-xs text-muted-fg">{x.then}</p>
            </li>
          ))}
        </ul>
      </Lane>

      <Lane icon={<ListChecks className="size-5" />} title="6. Regras de envio" description="O Orquestrador confere tudo isto antes de cada fluxo sair.">
        <ul className="grid gap-x-6 gap-y-2 text-xs sm:grid-cols-2">
          <li className="flex gap-2">
            <Zap className="mt-0.5 size-4 shrink-0 text-subtle-fg" aria-hidden />
            <span>
              Ritmo do chip: um fluxo começa a cada poucos segundos e até 5 saem ao mesmo tempo.
              {myChips.length > 0 && ` ${myChips.map((c) => `${c.label}: a cada ${String(c.minGapSeconds).replace('.', ',')}s, até ${c.dailyCap.toLocaleString('pt-BR')} por dia`).join(' · ')}.`}
            </span>
          </li>
          <li className="flex gap-2">
            <Clock className="mt-0.5 size-4 shrink-0 text-subtle-fg" aria-hidden />
            <span>
              Janela de envio das {t.windowStart} às {t.windowEnd}. Toques das trilhas às {touchTime}.
            </span>
          </li>
          <li className="flex gap-2">
            <Hourglass className="mt-0.5 size-4 shrink-0 text-subtle-fg" aria-hidden />
            <span>{t.minGapHours}h entre um fluxo e outro para o mesmo lead.</span>
          </li>
          <li className="flex gap-2">
            <Repeat className="mt-0.5 size-4 shrink-0 text-subtle-fg" aria-hidden />
            <span>
              O mesmo fluxo nunca sai duas vezes para o mesmo lead.{recurring.length > 0 && ` Os recorrentes (${recurring.join(', ')}) viram edição nova quando mudam e podem sair de novo.`}
            </span>
          </li>
          <li className="flex gap-2">
            <Ban className="mt-0.5 size-4 shrink-0 text-subtle-fg" aria-hidden />
            <span>Fluxo marcado “revisar” ou com variável da semana vazia não sai e abre alerta.</span>
          </li>
          <li className="flex gap-2">
            <Inbox className="mt-0.5 size-4 shrink-0 text-subtle-fg" aria-hidden />
            <span>Comprador da lista, aluno, quem saiu e contato pessoal nunca recebem fluxo comercial.</span>
          </li>
        </ul>
      </Lane>
    </div>
  );
}
