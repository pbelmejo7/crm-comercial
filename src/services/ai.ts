import { CLOSED_STAGES } from '../domain/stages';
import { errMsg, log } from '../log';
import { formatLocal } from '../time';
import { addEvent, raiseAlert } from './history';
import { applySignals, getExpert, getLead, markWon, optOut, toAluno, supportAlert, queueMessage } from './leads';
import { getMedia } from './media';
import type { RenderedStep } from './flows';
import { getSecret } from './secrets';
import { loadSettings, type Settings } from './settings';
import type { Ctx, ExpertRow, FlowRow, LeadRow } from './types';

const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';
const IA = { name: 'IA' };

export class NoAiKey extends Error {
  constructor() {
    super('chave da OpenRouter não configurada');
  }
}

export async function aiKey(ctx: Ctx): Promise<string | null> {
  return (await getSecret(ctx.db, ctx.config.APP_SECRET, 'openrouter_api_key')) ?? ctx.config.OPENROUTER_API_KEY ?? null;
}

type Content = string | ({ type: 'text'; text: string } | { type: 'input_audio'; input_audio: { data: string; format: string } })[];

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

export async function conversationText(ctx: Ctx, leadId: string, limit = 40): Promise<string> {
  const rows = await ctx.db<{ origin: string; type: string; body: string | null; transcript: string | null; wa_timestamp: Date }[]>`
    select origin, type, body, transcript, wa_timestamp from (
      select origin, type, body, transcript, wa_timestamp from messages
      where lead_id = ${leadId} and status <> 'queued' order by wa_timestamp desc limit ${limit}
    ) m order by wa_timestamp`;
  return rows
    .map((m) => {
      const content =
        m.type === 'text' ? (m.body ?? '') : m.type === 'audio' ? `[áudio] ${m.transcript ?? '(sem transcrição)'}` : `[${m.type}] ${m.body ?? ''}`;
      return `[${formatLocal(m.wa_timestamp)}] ${ORIGIN_LABEL[m.origin] ?? m.origin}: ${content}`;
    })
    .join('\n');
}

export const DEFAULT_PROMPT = (expertName: string, salesUrl: string) => `Você é ${expertName}, especialista do Shop Center, respondendo no seu WhatsApp comercial leads que vieram das suas lives.

Sobre o Shop Center: ensina a vender na Shopee sem estoque (o fornecedor envia), com fornecedores, aulas, lives e suporte. O plano Vitalício custa R$ 295, pagamento único. Garantia: se a pessoa não vender nas primeiras semanas, você mesmo ajuda a pedir o reembolso, e acompanha do anúncio até a venda.

Página de vendas (único link que você manda): ${salesUrl}

Regras que nunca quebram:
- Nunca baixe o preço, nunca invente desconto, cupom ou condição que não foi informada.
- Nunca mande link de checkout ou de pagamento; só a página de vendas acima.
- Nunca fale de pagamento recusado, boleto vencido ou carrinho abandonado.
- Nunca prometa resultado ou valor de faturamento.
- Se a pessoa já é aluna ou fala de acesso, senha, reembolso ou estorno: diga que o suporte vai ajudar e não venda nada.
- Se a pessoa pedir para parar, respeite na hora.
- Se não souber a resposta, diga que vai confirmar e não invente.

Estilo: português do Brasil, informal, frases curtas, como mensagem de WhatsApp. No máximo 3 frases curtas. Termine com uma pergunta simples quando fizer sentido. Sem emojis em excesso.`;

export function promptFor(expert: ExpertRow): string {
  return expert.ai_prompt?.trim() || DEFAULT_PROMPT(expert.name, expert.sales_url);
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

export interface Classification {
  sair: boolean;
  aluno_ou_suporte: boolean;
  disse_que_comprou: boolean;
  objecao: boolean;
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
        content: `Você lê conversas de WhatsApp de um time comercial com leads e responde só JSON com as chaves:
"sair" (o lead pediu claramente para não receber mais mensagens),
"aluno_ou_suporte" (a pessoa já é aluna/cliente ou fala de acesso, senha, reembolso, estorno),
"disse_que_comprou" (o lead afirma que já comprou ou pagou),
"objecao" (o lead levantou objeção de preço, confiança ou tempo),
"perfil" ("nunca_vendeu", "ja_vende" ou null se não dá para saber),
"resumo" (uma frase sobre o momento do lead).
Na dúvida, use false. Considere principalmente as últimas mensagens do lead.`,
      },
      { role: 'user', content: convo },
    ],
  });
  const r = parseJson<Partial<Classification>>(text);
  return {
    sair: !!r.sair,
    aluno_ou_suporte: !!r.aluno_ou_suporte,
    disse_que_comprou: !!r.disse_que_comprou,
    objecao: !!r.objecao,
    perfil: r.perfil === 'ja_vende' || r.perfil === 'nunca_vendeu' ? r.perfil : null,
    resumo: typeof r.resumo === 'string' ? r.resumo.slice(0, 300) : '',
  };
}

export async function suggestReply(ctx: Ctx, s: Settings, lead: LeadRow, expert: ExpertRow, convo: string): Promise<string> {
  return chat(ctx, {
    expertId: lead.expert_id,
    purpose: 'resposta',
    model: s.aiModelReply,
    maxTokens: 300,
    messages: [
      { role: 'system', content: promptFor(expert) },
      {
        role: 'user',
        content: `Conversa até agora (mais recente por último):\n${convo}\n\nEscreva a próxima mensagem para o lead, respondendo a última mensagem dele. Só o texto da mensagem.`,
      },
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

/** Transcreve áudios pendentes (do lead e da equipe) e aplica os sinais do texto transcrito. */
export async function transcribeTick(ctx: Ctx): Promise<{ done: number } | { skipped: string }> {
  if (!(await aiKey(ctx))) return { skipped: 'sem chave da OpenRouter' };
  const s = await loadSettings(ctx.db);
  const rows = await ctx.db<{ id: string; lead_id: string | null; media_id: string; media_mime: string | null; direction: string }[]>`
    select id, lead_id, media_id, media_mime, direction from messages
    where transcript_status = 'pending' and media_id is not null
    order by created_at limit 5`;
  let done = 0;
  for (const m of rows) {
    try {
      const media = await getMedia(ctx.db, m.media_id);
      if (!media) throw new Error('mídia sumiu');
      const lead = m.lead_id ? await getLead(ctx.db, m.lead_id) : null;
      const text = await transcribe(ctx, s, lead?.expert_id ?? null, media.data.toString('base64'), m.media_mime ?? media.mime);
      await ctx.db`update messages set transcript = ${text}, transcript_status = 'done' where id = ${m.id}`;
      if (lead && m.direction === 'in') {
        await ctx.db.begin(async (tx) => {
          const l = await getLead(tx, lead.id, true);
          if (l) await applySignals(tx, s, l, await getExpert(tx, l.expert_id), text, IA);
        });
      }
      done++;
    } catch (e) {
      if (e instanceof NoAiKey) break;
      await ctx.db`update messages set transcript_status = 'failed', error = ${errMsg(e)} where id = ${m.id}`;
      log.warn('transcrição falhou', { message: m.id, error: errMsg(e) });
    }
  }
  return { done };
}

/** Classifica a conversa quando o lead escreve e, se o expert tiver IA ligada, sugere (ou envia) a resposta. */
export async function aiTick(ctx: Ctx): Promise<{ leads: number } | { skipped: string }> {
  if (!(await aiKey(ctx))) return { skipped: 'sem chave da OpenRouter' };
  const s = await loadSettings(ctx.db);
  const pending = await ctx.db<{ lead_id: string; last_id: string }[]>`
    select m.lead_id, (array_agg(m.id order by m.wa_timestamp desc))[1] as last_id
    from messages m
    where m.direction = 'in' and m.ai_checked_at is null and m.lead_id is not null
      and m.created_at > now() - interval '2 days'
      and (m.type <> 'audio' or m.transcript_status in ('done', 'failed'))
    group by m.lead_id limit 10`;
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
      await ctx.db`update messages set ai_checked_at = now() where lead_id = ${p.lead_id} and direction = 'in' and ai_checked_at is null`;
    }
  }
  return { leads: n };
}

async function handleLead(ctx: Ctx, s: Settings, leadId: string, lastMessageId: string) {
  const lead = await getLead(ctx.db, leadId);
  if (!lead || CLOSED_STAGES.includes(lead.stage)) return;
  const expert = await getExpert(ctx.db, lead.expert_id);
  const convo = await conversationText(ctx, lead.id);
  const c = await classify(ctx, s, lead, convo);

  const changed = await ctx.db.begin(async (tx) => {
    const l = await getLead(tx, leadId, true);
    if (!l || CLOSED_STAGES.includes(l.stage)) return true;
    if (c.sair) return !!(await optOut(tx, s, l, IA, `IA: pediu para sair (${c.resumo})`, true));
    if (c.disse_que_comprou) return !!(await markWon(tx, l, IA, `IA: disse que comprou (${c.resumo})`));
    if (c.aluno_ou_suporte) {
      const a = await toAluno(tx, l, IA, `IA: aluno/suporte (${c.resumo})`);
      await supportAlert(tx, a, expert, c.resumo);
      return true;
    }
    if (c.perfil && !l.profile) await tx`update leads set profile = ${c.perfil} where id = ${l.id}`;
    if (c.objecao && l.estagio !== 'E4') {
      await tx`update leads set estagio = 'E4' where id = ${l.id}`;
      await addEvent(tx, l.id, 'note', IA, { detail: `IA: objeção (${c.resumo})` });
    }
    return false;
  });
  if (changed) return;

  const fresh = await getLead(ctx.db, leadId);
  if (!fresh || expert.ai_mode === 'off' || fresh.last_message_dir !== 'in') return;
  const [already] = await ctx.db`select 1 from ai_suggestions where for_message_id = ${lastMessageId}`;
  if (already) return;
  const text = await suggestReply(ctx, s, fresh, expert, convo);
  const hot = fresh.stage === 'novo' || fresh.stage === 'atendimento' || fresh.stage === 'cibelly';
  const auto = expert.ai_mode === 'auto' && !hot && s.sendMode === 'live';
  await ctx.db`
    insert into ai_suggestions (lead_id, for_message_id, text, status, model)
    values (${leadId}, ${lastMessageId}, ${text}, ${auto ? 'auto_sent' : 'pending'}, ${s.aiModelReply})`;
  if (auto) await queueMessage(ctx.db, fresh, text, 'ia');
}
