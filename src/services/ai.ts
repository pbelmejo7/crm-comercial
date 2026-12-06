import { firstName } from '../domain/template';
import { CLOSED_STAGES, STAGES } from '../domain/stages';
import { errMsg, log } from '../log';
import { formatLocal } from '../time';
import { weeklyVariables } from './flows';
import { addEvent, raiseAlert } from './history';
import {
  applySignals,
  getExpert,
  getLead,
  markHot,
  markWon,
  optOut,
  purchaseAlert,
  queueMessage,
  supportAlert,
  toAluno,
  toPessoal,
} from './leads';
import { getMedia } from './media';
import type { RenderedStep } from './flows';
import { getSecret } from './secrets';
import { loadSettings, type Settings } from './settings';
import type { Ctx, ExpertRow, FlowRow, LeadRow } from './types';

const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';
const IA = { name: 'IA' };
const MAX_PDF_BYTES = 5 * 1024 * 1024;

export class NoAiKey extends Error {
  constructor() {
    super('chave da OpenRouter não configurada');
  }
}

export async function aiKey(ctx: Ctx): Promise<string | null> {
  return (await getSecret(ctx.db, ctx.config.APP_SECRET, 'openrouter_api_key')) ?? ctx.config.OPENROUTER_API_KEY ?? null;
}

type Part =
  | { type: 'text'; text: string }
  | { type: 'input_audio'; input_audio: { data: string; format: string } }
  | { type: 'image_url'; image_url: { url: string } }
  | { type: 'file'; file: { filename: string; file_data: string } };
type Content = string | Part[];

interface ChatInput {
  expertId: string | null;
  purpose: string;
  model: string;
  messages: { role: 'system' | 'user' | 'assistant'; content: Content }[];
  json?: boolean;
  maxTokens?: number;
}

export async function chat(ctx: Ctx, input: ChatInput): Promise<string> {
  const key = await aiKey(ctx);
  if (!key) throw new NoAiKey();
  let ok = false;
  let error: string | null = null;
  let usage: { prompt_tokens?: number; completion_tokens?: number; cost?: number } = {};
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', 'x-title': 'CRM Comercial' },
      body: JSON.stringify({
        model: input.model,
        messages: input.messages,
        max_tokens: input.maxTokens ?? 800,
        temperature: input.json ? 0 : 0.6,
        usage: { include: true },
        ...(input.json ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: AbortSignal.timeout(90_000),
    });
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: typeof usage; error?: { message?: string } };
    if (!res.ok || body.error) throw new Error(`OpenRouter ${res.status}: ${body.error?.message ?? 'erro'}`);
    usage = body.usage ?? {};
    const text = body.choices?.[0]?.message?.content?.trim() ?? '';
    if (!text) throw new Error('resposta vazia da IA');
    ok = true;
    return text;
  } catch (e) {
    error = errMsg(e);
    throw e;
  } finally {
    await ctx.db`
      insert into ai_calls (expert_id, purpose, model, tokens_in, tokens_out, cost_usd, ok, error)
      values (${input.expertId}, ${input.purpose}, ${input.model}, ${usage.prompt_tokens ?? null}, ${usage.completion_tokens ?? null},
              ${usage.cost ?? null}, ${ok}, ${error})`.catch(() => {});
  }
}

function parseJson<T>(text: string): T {
  const clean = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  return JSON.parse(clean) as T;
}

const ORIGIN_LABEL: Record<string, string> = { lead: 'Lead', celular: 'Equipe (celular)', crm: 'Equipe (CRM)', fluxo: 'Fluxo automático', ia: 'IA', sistema: 'Sistema' };
const TYPE_LABEL: Record<string, string> = { image: 'imagem', video: 'vídeo', document: 'documento', sticker: 'figurinha' };

export async function conversationText(ctx: Ctx, leadId: string, limit = 40): Promise<string> {
  const rows = await ctx.db<{ origin: string; type: string; body: string | null; transcript: string | null; wa_timestamp: Date }[]>`
    select origin, type, body, transcript, wa_timestamp from (
      select origin, type, body, transcript, wa_timestamp from messages
      where lead_id = ${leadId} and status <> 'queued' order by wa_timestamp desc limit ${limit}
    ) m order by wa_timestamp`;
  return rows
    .map((m) => {
      let content: string;
      if (m.type === 'text' || m.type === 'other') content = m.body ?? '';
      else if (m.type === 'audio') content = `[áudio] ${m.transcript ?? '(sem transcrição)'}`;
      else content = `[${TYPE_LABEL[m.type] ?? m.type}]${m.body ? ` ${m.body}` : ''}${m.transcript ? ` (leitura: ${m.transcript})` : ''}`;
      return `[${formatLocal(m.wa_timestamp)}] ${ORIGIN_LABEL[m.origin] ?? m.origin}: ${content}`;
    })
    .join('\n');
}

/** Regras fixas do Atendente IA: valem para todo expert e não são editáveis na tela. */
export function baseRules(expertName: string, salesUrl: string): string {
  return `Você escreve as mensagens do WhatsApp comercial de ${expertName}, do Shop Center, para leads que vieram das lives. Escreva na primeira pessoa, como ${expertName} escreveria.

Regras que nunca quebram:
- Não se apresente como robô nem como assistente virtual. Se o lead perguntar diretamente se está falando com um robô, com uma IA ou com o próprio ${expertName}, não minta: diga que é o atendimento da equipe de ${expertName} e ofereça chamar a Cibelly, da equipe, para continuar a conversa.
- Nunca baixe o preço. Nunca invente desconto, cupom, parcelamento, bônus ou condição que não esteja nas informações abaixo.
- Links que você pode mandar: a página de vendas (${salesUrl}) e o link da live da semana, quando estiver no contexto. Nunca mande link de checkout ou de pagamento.
- Nunca fale de pagamento recusado, boleto vencido ou carrinho abandonado.
- Nunca prometa resultado, valor de faturamento ou prazo para vender.
- Se o lead quer pagar agora, pergunta forma de pagamento (Pix, cartão, parcelamento, boleto), pede para falar com uma pessoa ou traz um problema que você não resolve: diga que a Cibelly, da equipe, já vai falar com ele por aqui. Não tente resolver pagamento.
- Se a pessoa já é aluna ou fala de acesso, senha, login, reembolso ou estorno: diga que o suporte de alunos vai ajudar e não venda nada.
- Se a pessoa pedir para parar, respeite na hora.
- Se não souber a resposta, diga que vai confirmar com a equipe. Não invente.

Estilo: português do Brasil, informal, frases curtas, como mensagem de WhatsApp. No máximo 3 frases curtas. Use o primeiro nome do lead de vez em quando. Termine com uma pergunta simples quando fizer sentido. No máximo um emoji, e só se combinar.`;
}

/** Conhecimento de vendas padrão, tirado do doc de copies. Cada expert pode trocar o texto em Configurações. */
export function defaultKnowledge(expertName: string): string {
  return `O que é o Shop Center: ensina a vender na Shopee sem estoque. O fornecedor envia o produto, então ninguém precisa comprar peça antes. Inclui fornecedores, aulas, lives e suporte.

Preço: o plano Vitalício custa R$ 295, pagamento único. Dividido por um ano dá uns 80 centavos por dia, e do segundo ano em diante não se paga mais nada. As primeiras vendas já pagam o acesso.

Garantia: se a pessoa não vender nas primeiras semanas, ${expertName} ajuda a pedir o reembolso. E acompanha de perto, do anúncio até a venda.

Lives: ${expertName} vende ao vivo na Shopee nas lives. Horário, tema e link da semana vêm no contexto do lead, quando estiverem preenchidos.

Como responder às objeções:
- Preço ("tá caro", "não tenho dinheiro agora"): faça a conta do dia (uns 80 centavos por dia no primeiro ano), lembre que é vitalício e que as primeiras vendas pagam o acesso.
- Confiança ("é golpe?", "funciona mesmo?"): a garantia (se não vender nas primeiras semanas, ${expertName} ajuda a pedir o reembolso) e o acompanhamento do anúncio até a venda. Convide para ver uma live e as vendas acontecendo na tela.
- Tempo ("não tenho tempo"): sem estoque, sem embalar e sem enviar, porque o fornecedor cuida disso. Dá para começar no ritmo da pessoa.
- Iniciante ("nunca vendi nada", "não sei mexer"): conte que alunos que também nunca tinham vendido começaram pelo primeiro passo (use o aluno e o resultado da semana, se estiverem no contexto). Ninguém fica sozinho: tem aulas e acompanhamento do anúncio até a venda.

Objetivo da conversa: tirar a dúvida do lead e levar para a página de vendas. Quando o lead estiver pronto para pagar, a Cibelly assume.`;
}

export function knowledgeFor(expert: ExpertRow): string {
  return expert.ai_prompt?.trim() || defaultKnowledge(expert.name);
}

const PROFILE_LABEL = { nunca_vendeu: 'nunca vendeu', ja_vende: 'já vende' } as const;
const HIDDEN_VARIABLES = new Set(['CONDIÇÃO']);

async function leadContext(ctx: Ctx, lead: LeadRow): Promise<string> {
  const vars = await weeklyVariables(ctx.db, lead.expert_id);
  const flows = await ctx.db<{ code: string }[]>`
    select distinct f.code from flow_runs r join flows f on f.id = r.flow_id where r.lead_id = ${lead.id} and r.status = 'sent' order by f.code`;
  const week = Object.entries(vars)
    .filter(([k, v]) => v.trim() && !HIDDEN_VARIABLES.has(k))
    .map(([k, v]) => `${k}: ${v}`);
  const lines = [
    `Nome: ${firstName(lead.name) || firstName(lead.push_name) || '(não sabemos)'}`,
    `Etapa no CRM: ${STAGES[lead.stage].label}`,
    `Perfil: ${lead.profile ? PROFILE_LABEL[lead.profile] : 'não sabemos'}`,
    lead.first_inbound_at ? `Primeira mensagem: ${formatLocal(lead.first_inbound_at, 'dd/MM')}` : null,
    flows.length ? `Fluxos automáticos que já recebeu: ${flows.map((f) => f.code).join(', ')}` : null,
    week.length ? `Informações da semana: ${week.join('; ')}` : null,
  ];
  return lines.filter(Boolean).join('\n');
}

export function systemPrompt(expert: ExpertRow, context: string): string {
  return `${baseRules(expert.name, expert.sales_url)}

Informações de vendas:
${knowledgeFor(expert)}

Contexto deste lead (use para responder, não repita para o lead):
${context}`;
}

/** Transcreve áudio do WhatsApp (ogg/opus). */
export async function transcribe(ctx: Ctx, s: Settings, expertId: string | null, base64: string, mime: string): Promise<string> {
  const format = /mpeg|mp3/.test(mime) ? 'mp3' : /wav/.test(mime) ? 'wav' : /mp4|m4a|aac/.test(mime) ? 'm4a' : 'ogg';
  return chat(ctx, {
    expertId,
    purpose: 'transcricao',
    model: s.aiModelFast,
    maxTokens: 1200,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Transcreva este áudio de WhatsApp em português do Brasil, palavra por palavra. Responda só com a transcrição, sem comentários.' },
          { type: 'input_audio', input_audio: { data: base64, format } },
        ],
      },
    ],
  });
}

/** Lê imagem ou PDF que o lead mandou. Comprovante de pagamento vem marcado para o classificador. */
export async function readMedia(ctx: Ctx, s: Settings, expertId: string | null, kind: 'image' | 'pdf', base64: string, mime: string): Promise<string> {
  const what = kind === 'image' ? 'Esta imagem' : 'Este documento (PDF)';
  const file: Part =
    kind === 'image'
      ? { type: 'image_url', image_url: { url: `data:${mime};base64,${base64}` } }
      : { type: 'file', file: { filename: 'documento.pdf', file_data: `data:application/pdf;base64,${base64}` } };
  return chat(ctx, {
    expertId,
    purpose: 'leitura_midia',
    model: s.aiModelFast,
    maxTokens: 400,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `${what} foi enviado por um lead no WhatsApp de vendas do Shop Center. Em até 3 frases, diga o que mostra e transcreva os textos importantes. Se for comprovante de pagamento (Pix, transferência, cartão ou boleto pago), comece com "COMPROVANTE DE PAGAMENTO:" e informe valor, data e quem recebeu, se aparecerem. Responda só com a descrição.`,
          },
          file,
        ],
      },
    ],
  });
}

export type Objection = 'preco' | 'confianca' | 'tempo' | 'iniciante';
const OBJECTIONS: readonly Objection[] = ['preco', 'confianca', 'tempo', 'iniciante'];
const OBJECTION_LABEL: Record<Objection, string> = { preco: 'preço', confianca: 'confiança', tempo: 'tempo', iniciante: 'iniciante' };

export interface Classification {
  sair: boolean;
  aluno_ou_suporte: boolean;
  disse_que_comprou: boolean;
  comprovante: boolean;
  pessoal: boolean;
  quente: boolean;
  motivo_quente: string;
  objecao: Objection | null;
  perfil: 'nunca_vendeu' | 'ja_vende' | null;
  resumo: string;
}

export async function classify(ctx: Ctx, s: Settings, lead: LeadRow, convo: string): Promise<Classification> {
  const text = await chat(ctx, {
    expertId: lead.expert_id,
    purpose: 'classificacao',
    model: s.aiModelFast,
    json: true,
    maxTokens: 400,
    messages: [
      {
        role: 'system',
        content: `Você lê conversas de WhatsApp entre o time comercial do Shop Center (curso de vendas na Shopee) e um contato, e responde só JSON com as chaves:
"sair": o contato pediu claramente para não receber mais mensagens;
"aluno_ou_suporte": a pessoa já é aluna/cliente ou fala de acesso, senha, login, reembolso ou estorno;
"disse_que_comprou": o contato afirma que já comprou ou já pagou;
"comprovante": o contato mandou comprovante de pagamento (aparece como "COMPROVANTE DE PAGAMENTO" na leitura de imagem ou documento);
"pessoal": o contato claramente não é lead de vendas: família, amigo, fornecedor, entregador, outra empresa ou assunto pessoal do dono do número;
"quente": o lead quer comprar agora, pergunta como pagar ou sobre forma de pagamento (Pix, cartão, parcelamento, boleto), pede para falar com uma pessoa ou precisa de ajuda que só uma pessoa resolve;
"motivo_quente": frase curta com o motivo, quando "quente" for true;
"objecao": "preco", "confianca", "tempo", "iniciante" ou null, a objeção que o lead levantou nas últimas mensagens;
"perfil": "nunca_vendeu", "ja_vende" ou null se não dá para saber;
"resumo": uma frase sobre o momento do contato.
Na dúvida, use false ou null. Considere principalmente as últimas mensagens do contato. Mensagens de Equipe, Fluxo automático, IA e Sistema são do time comercial, não do contato.`,
      },
      { role: 'user', content: convo },
    ],
  });
  const r = parseJson<Record<string, unknown>>(text);
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  return {
    sair: r.sair === true,
    aluno_ou_suporte: r.aluno_ou_suporte === true,
    disse_que_comprou: r.disse_que_comprou === true,
    comprovante: r.comprovante === true,
    pessoal: r.pessoal === true,
    quente: r.quente === true,
    motivo_quente: str(r.motivo_quente, 200),
    objecao: OBJECTIONS.includes(r.objecao as Objection) ? (r.objecao as Objection) : null,
    perfil: r.perfil === 'ja_vende' || r.perfil === 'nunca_vendeu' ? r.perfil : null,
    resumo: str(r.resumo, 300),
  };
}

export async function suggestReply(
  ctx: Ctx,
  s: Settings,
  lead: LeadRow,
  expert: ExpertRow,
  convo: string,
  mode: 'reply' | 'handoff' = 'reply',
): Promise<string> {
  const task =
    mode === 'handoff'
      ? 'O lead acabou de ser passado para a Cibelly, da equipe, que vai continuar o atendimento. Escreva uma mensagem curta respondendo o lead e avisando que a Cibelly já vai falar com ele por aqui. Não resolva pagamento.'
      : 'Escreva a próxima mensagem para o lead, respondendo às últimas mensagens dele.';
  return chat(ctx, {
    expertId: lead.expert_id,
    purpose: mode === 'handoff' ? 'resposta_cibelly' : 'resposta',
    model: s.aiModelReply,
    maxTokens: 300,
    messages: [
      { role: 'system', content: systemPrompt(expert, await leadContext(ctx, lead)) },
      { role: 'user', content: `Conversa até agora (mais recente por último):\n${convo}\n\n${task} Só o texto da mensagem, sem aspas.` },
    ],
  });
}

export async function aiGate(
  ctx: Ctx,
  lead: LeadRow,
  expert: ExpertRow,
  flow: FlowRow,
  steps: RenderedStep[],
): Promise<{ decision: 'enviar' | 'pular' | 'conversa' | 'parar'; reason: string }> {
  const s = await loadSettings(ctx.db);
  const convo = await conversationText(ctx, lead.id);
  const msg = steps.map((st) => (st.kind === 'text' ? st.text : '[áudio do expert]')).join('\n');
  const text = await chat(ctx, {
    expertId: lead.expert_id,
    purpose: 'porteiro',
    model: s.aiModelFast,
    json: true,
    maxTokens: 200,
    messages: [
      {
        role: 'system',
        content: `Você decide se uma mensagem automática de cadência de vendas pode sair agora para o lead, lendo a conversa inteira.
Responda JSON {"decision": "enviar"|"pular"|"conversa"|"parar", "reason": "..."}.
"pular": a mensagem não faz sentido agora (já respondido, repetitivo). "conversa": o lead está no meio de uma conversa e precisa de resposta humana. "parar": o lead pediu para sair ou já comprou. Na dúvida, "enviar".`,
      },
      { role: 'user', content: `Expert: ${expert.name}\nFluxo ${flow.code} · ${flow.name}\n\nConversa:\n${convo || '(sem mensagens)'}\n\nMensagem que vai sair:\n${msg}` },
    ],
  });
  const r = parseJson<{ decision?: string; reason?: string }>(text);
  const d = r.decision === 'pular' || r.decision === 'conversa' || r.decision === 'parar' ? r.decision : 'enviar';
  return { decision: d, reason: (r.reason ?? '').slice(0, 200) };
}

/** Lê áudios, imagens e PDFs pendentes. Do áudio do lead também saem os sinais do texto transcrito. */
export async function transcribeTick(ctx: Ctx): Promise<{ done: number } | { skipped: string }> {
  if (!(await aiKey(ctx))) return { skipped: 'sem chave da OpenRouter' };
  const s = await loadSettings(ctx.db);
  const rows = await ctx.db<{ id: string; lead_id: string | null; media_id: string; media_mime: string | null; direction: string; type: string }[]>`
    select id, lead_id, media_id, media_mime, direction, type from messages
    where transcript_status = 'pending' and media_id is not null
    order by created_at limit 5`;
  let done = 0;
  for (const m of rows) {
    try {
      const media = await getMedia(ctx.db, m.media_id);
      if (!media) throw new Error('mídia sumiu');
      const lead = m.lead_id ? await getLead(ctx.db, m.lead_id) : null;
      const expertId = lead?.expert_id ?? null;
      const mime = m.media_mime ?? media.mime;
      const b64 = () => media.data.toString('base64');
      let text: string;
      if (m.type === 'audio') text = await transcribe(ctx, s, expertId, b64(), mime);
      else if (m.type === 'image') text = await readMedia(ctx, s, expertId, 'image', b64(), mime);
      else if (m.type === 'document' && mime === 'application/pdf' && media.size <= MAX_PDF_BYTES) text = await readMedia(ctx, s, expertId, 'pdf', b64(), mime);
      else {
        await ctx.db`update messages set transcript_status = 'skipped' where id = ${m.id}`;
        continue;
      }
      await ctx.db`update messages set transcript = ${text}, transcript_status = 'done' where id = ${m.id}`;
      if (lead && m.direction === 'in' && m.type === 'audio') {
        await ctx.db.begin(async (tx) => {
          const l = await getLead(tx, lead.id, true);
          if (l) await applySignals(tx, s, l, await getExpert(tx, l.expert_id), text, IA);
        });
      }
      done++;
    } catch (e) {
      if (e instanceof NoAiKey) break;
      await ctx.db`update messages set transcript_status = 'failed', error = ${errMsg(e)} where id = ${m.id}`;
      log.warn('leitura de mídia falhou', { message: m.id, error: errMsg(e) });
    }
  }
  return { done };
}

/**
 * Lê a conversa quando o lead para de escrever (espera alguns segundos para juntar mensagens picadas),
 * aplica o que entendeu e, com a IA ligada no expert, sugere ou envia a resposta.
 */
export async function aiTick(ctx: Ctx): Promise<{ leads: number } | { skipped: string }> {
  if (!(await aiKey(ctx))) return { skipped: 'sem chave da OpenRouter' };
  const s = await loadSettings(ctx.db);
  const quietSince = new Date(ctx.now().getTime() - s.aiDebounceSeconds * 1000);
  const pending = await ctx.db<{ lead_id: string; last_id: string; ids: string[] }[]>`
    select m.lead_id, (array_agg(m.id order by m.wa_timestamp desc))[1] as last_id, array_agg(m.id) as ids
    from messages m
    where m.direction = 'in' and m.ai_checked_at is null and m.lead_id is not null
      and m.created_at > now() - interval '2 days'
    group by m.lead_id
    having max(m.wa_timestamp) <= ${quietSince} and bool_and(m.transcript_status is null or m.transcript_status <> 'pending')
    order by max(m.wa_timestamp) limit 10`;
  let n = 0;
  for (const p of pending) {
    try {
      await handleLead(ctx, s, p.lead_id, p.last_id);
      n++;
    } catch (e) {
      if (e instanceof NoAiKey) break;
      log.warn('IA falhou no lead', { lead: p.lead_id, error: errMsg(e) });
      await raiseAlert(ctx.db, { kind: 'ai', severity: 'warn', title: 'IA com erro', body: errMsg(e), dedupeKey: `ai:${new Date().toISOString().slice(0, 13)}` });
    } finally {
      await ctx.db`update messages set ai_checked_at = now() where id = any(${ctx.db.array(p.ids)}::uuid[])`;
    }
  }
  return { leads: n };
}

async function teamWroteRecently(ctx: Ctx, leadId: string, now: Date, minutes: number): Promise<boolean> {
  if (minutes <= 0) return false;
  const [row] = await ctx.db`
    select 1 from messages
    where lead_id = ${leadId} and direction = 'out' and origin in ('celular', 'crm')
      and wa_timestamp > ${new Date(now.getTime() - minutes * 60_000)}
    limit 1`;
  return !!row;
}

async function handleLead(ctx: Ctx, s: Settings, leadId: string, lastMessageId: string) {
  const lead = await getLead(ctx.db, leadId);
  if (!lead || CLOSED_STAGES.includes(lead.stage)) return;
  const expert = await getExpert(ctx.db, lead.expert_id);
  const convo = await conversationText(ctx, lead.id);
  const c = await classify(ctx, s, lead, convo);
  const now = ctx.now();

  const outcome = await ctx.db.begin(async (tx) => {
    const l = await getLead(tx, leadId, true);
    if (!l || CLOSED_STAGES.includes(l.stage)) return 'closed' as const;
    const why = c.resumo ? ` (${c.resumo})` : '';
    if (c.sair) {
      await optOut(tx, s, l, IA, `IA: pediu para sair${why}`, true);
      return 'closed' as const;
    }
    if (c.comprovante || c.disse_que_comprou) {
      const won = await markWon(tx, l, IA, `IA: ${c.comprovante ? 'mandou comprovante de pagamento' : 'disse que comprou'}${why}`);
      await purchaseAlert(tx, won, c.comprovante ? 'mandou comprovante de pagamento' : 'disse que comprou');
      return 'closed' as const;
    }
    if (c.aluno_ou_suporte) {
      const a = await toAluno(tx, l, IA, `IA: aluno/suporte${why}`);
      await supportAlert(tx, a, expert, c.resumo);
      return 'closed' as const;
    }
    if (c.pessoal) {
      await toPessoal(tx, l, IA, `IA: contato pessoal, fora do comercial${why}`);
      return 'closed' as const;
    }
    if (c.perfil && !l.profile) await tx`update leads set profile = ${c.perfil} where id = ${l.id}`;
    if (c.objecao && l.estagio !== 'E4') {
      await tx`update leads set estagio = 'E4' where id = ${l.id}`;
      await addEvent(tx, l.id, 'note', IA, { detail: `IA: objeção de ${OBJECTION_LABEL[c.objecao]}${why}` });
    }
    if (c.quente && (await markHot(tx, l, c.motivo_quente || c.resumo || 'quer comprar', IA, now))) return 'hot' as const;
    return 'open' as const;
  });
  if (outcome === 'closed') return;

  const fresh = await getLead(ctx.db, leadId);
  if (!fresh || expert.ai_mode === 'off' || fresh.ai_paused || fresh.last_message_dir !== 'in') return;
  const [already] = await ctx.db`select 1 from ai_suggestions where for_message_id = ${lastMessageId}`;
  if (already) return;

  const cibellyWindow = fresh.stage === 'novo' || fresh.stage === 'atendimento' || fresh.stage === 'cibelly';
  const canAuto =
    expert.ai_mode === 'auto' && s.sendMode === 'live' && !cibellyWindow && !(await teamWroteRecently(ctx, fresh.id, now, s.teamTakeoverMinutes));
  const justHot = outcome === 'hot';
  const waitingCibelly = !!fresh.hot_at && !justHot;
  const auto = canAuto && !waitingCibelly;
  const text = await suggestReply(ctx, s, fresh, expert, convo, justHot && auto ? 'handoff' : 'reply');
  await ctx.db`
    insert into ai_suggestions (lead_id, for_message_id, text, status, model)
    values (${leadId}, ${lastMessageId}, ${text}, ${auto ? 'auto_sent' : 'pending'}, ${s.aiModelReply})`;
  if (auto) await queueMessage(ctx.db, fresh, text, 'ia');
}
