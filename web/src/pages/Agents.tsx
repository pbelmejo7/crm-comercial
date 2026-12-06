import { useQuery } from '@tanstack/react-query';
import { Bot } from 'lucide-react';
import { Badge, Card, ErrorBox, PageHeader, Spinner, Stat } from '../components/ui';
import { api, serverNow } from '../lib/api';
import { num, relative } from '../lib/format';

interface Job {
  job: string;
  label: string;
  agent: string;
  everySeconds: number;
  lastRunAt: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  lastResult: unknown;
}

interface AgentsData {
  jobs: Job[];
  queues: { events: number; queuedMessages: number; transcripts: number; aiCallsToday: number; aiCostToday: number; aiErrorsToday: number };
}

const AGENT_TEXT: Record<string, string> = {
  Orquestrador:
    'Recebe as mensagens, agenda a cadência (00, triagem das 2h, D0–D7, reativação, nutrição) e dispara os fluxos: vários ao mesmo tempo por chip, um começando a cada poucos segundos, dentro da janela e do limite diário. Fluxo marcado "revisar" não sai.',
  'Atendente IA':
    'Espera o lead parar de escrever, lê texto, áudio, imagem e PDF e decide: saída, compra ou comprovante, aluno, contato pessoal, objeção, perfil e lead quente (vai para a Cibelly). Sugere a resposta; no modo automático responde sozinha, menos quando a equipe escreveu há pouco, quando a IA está pausada no lead ou quando ele espera a Cibelly.',
  Analista: 'Monta o relatório do dia e da semana com conversão, funil e números de cada fluxo, uma leitura curta do que foi bem e do que preocupa, e manda por WhatsApp para os números cadastrados.',
  Monitor: 'Confere chips, a fila de mensagens e a Evolution; avisa quando algo cai. Manda WhatsApp para a Cibelly (lead quente) e para o suporte (aluno).',
};

function health(j: Job): { tone: 'green' | 'amber' | 'red' | 'neutral'; label: string } {
  if (!j.lastRunAt) return { tone: 'neutral', label: 'ainda não rodou' };
  const late = serverNow() - new Date(j.lastRunAt).getTime() > Math.max(90_000, j.everySeconds * 3_000);
  if (late) return { tone: 'red', label: 'parado' };
  if (j.lastError) return { tone: 'amber', label: 'com erro' };
  return { tone: 'green', label: 'ok' };
}

export function AgentsPage() {
  const q = useQuery({ queryKey: ['agents'], queryFn: () => api.get<AgentsData>('/agents'), refetchInterval: 5_000 });
  if (q.isLoading) return <Spinner />;
  if (!q.data) return <div className="p-4"><ErrorBox error={q.error} /></div>;
  const agents = [...new Set(q.data.jobs.map((j) => j.agent))];
  const qs = q.data.queues;
  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6">
      <PageHeader title="Agentes" description="O que roda sozinho no servidor, e quando foi a última vez." />
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Mensagens na fila de entrada" value={num(qs.events)} />
        <Stat label="Áudios, imagens e PDFs para ler" value={num(qs.transcripts)} />
        <Stat label="Chamadas de IA hoje" value={num(qs.aiCallsToday)} sub={`${qs.aiErrorsToday} com erro`} />
        <Stat label="Custo de IA hoje" value={`US$ ${qs.aiCostToday.toFixed(2)}`} />
      </div>
      <div className="grid gap-3 md:grid-cols-2">
        {agents.map((a) => (
          <Card key={a} className="p-4">
            <h2 className="flex items-center gap-2 text-base font-bold">
              <Bot className="size-4 text-primary" aria-hidden /> {a}
            </h2>
            <p className="mt-1 text-sm text-muted-fg">{AGENT_TEXT[a]}</p>
            <ul className="mt-3 flex flex-col gap-2">
              {q.data!.jobs
                .filter((j) => j.agent === a)
                .map((j) => {
                  const h = health(j);
                  return (
                    <li key={j.job} className="rounded-lg border border-line p-2.5 text-sm">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold">{j.label}</span>
                        <Badge tone={h.tone}>{h.label}</Badge>
                      </div>
                      <p className="text-xs text-subtle-fg">
                        a cada {j.everySeconds >= 60 ? `${j.everySeconds / 60} min` : `${j.everySeconds} s`} · último ciclo {relative(j.lastRunAt) || 'nunca'}
                      </p>
                      {j.lastError && <p className="mt-1 text-xs text-danger">{j.lastError}</p>}
                      {j.lastResult != null && !j.lastError && (
                        <p className="mt-1 truncate font-mono text-[11px] text-subtle-fg" title={JSON.stringify(j.lastResult)}>
                          {JSON.stringify(j.lastResult)}
                        </p>
                      )}
                    </li>
                  );
                })}
            </ul>
          </Card>
        ))}
      </div>
    </div>
  );
}
