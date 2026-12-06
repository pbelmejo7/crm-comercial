import { afterEach, describe, expect, it, vi } from 'vitest';
import { aiTick, transcribeTick, type Classification } from '../../src/services/ai';
import { dispatcherTick, recoverOrphanRuns } from '../../src/services/dispatcher';
import { flowByCode, getFlow, saveFlow } from '../../src/services/flows';
import { ingestWebhook, processEvent, processPendingEvents } from '../../src/services/inbound';
import { notifyTick } from '../../src/services/notify';
import { buildReport, reportText, saveReport, sendReportWhatsapp } from '../../src/services/reports';
import { schedulerTick } from '../../src/services/scheduler';
import type { Settings } from '../../src/services/settings';
import type { RunRow } from '../../src/services/types';
import { inbound, leadByPhone, setupEnv, TEST_CONFIG, type TestEnv } from './helpers';

const PHONE = '5511988887777';
const CIBELLY = '5511955554444';
const SUPORTE = '5511944443333';

/** OpenRouter falsa: responde conforme o tipo de pedido e guarda o que foi pedido. */
class FakeAI {
  calls: { purpose: string; body: { messages: { role: string; content: unknown }[] } }[] = [];
  classification: Partial<Classification> = {};
  mediaReading = 'Foto de uma paisagem.';
  reply = 'Oi! Quer que eu te mande o link da página?';

  install() {
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (!String(url).includes('openrouter.ai')) throw new Error(`fetch inesperado: ${url}`);
      const body = JSON.parse(String(init.body)) as FakeAI['calls'][number]['body'];
      const system = body.messages.find((m) => m.role === 'system')?.content;
      const user = body.messages.find((m) => m.role === 'user')?.content;
      const parts = Array.isArray(user) ? (user as { type: string }[]) : [];
      let purpose: string;
      let content: string;
      if (typeof system === 'string' && system.startsWith('Você lê conversas')) {
        purpose = 'classificacao';
        content = JSON.stringify({ sair: false, aluno_ou_suporte: false, disse_que_comprou: false, comprovante: false, pessoal: false, quente: false, resumo: 'conversa', ...this.classification });
      } else if (parts.some((p) => p.type === 'image_url' || p.type === 'file')) {
        purpose = 'midia';
        content = this.mediaReading;
      } else if (parts.some((p) => p.type === 'input_audio')) {
        purpose = 'transcricao';
        content = 'quanto custa?';
      } else if (typeof system === 'string' && system.startsWith('Você é o analista')) {
        purpose = 'analista';
        content = 'Dia bom.';
      } else {
        purpose = 'resposta';
        content = this.reply;
      }
      this.calls.push({ purpose, body });
      return new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0001 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    return this;
  }

  count(purpose: string) {
    return this.calls.filter((c) => c.purpose === purpose).length;
  }

  lastUserText(purpose: string): string {
    const call = this.calls.filter((c) => c.purpose === purpose).at(-1);
    const content = call?.body.messages.find((m) => m.role === 'user')?.content;
    return typeof content === 'string' ? content : '';
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

async function agentEnv(settings: Partial<Settings> = {}) {
  const env = await setupEnv(settings);
  env.ctx.config = { ...TEST_CONFIG, OPENROUTER_API_KEY: 'chave-de-teste', PUBLIC_URL: 'https://crm.teste' };
  return { env, ai: new FakeAI().install() };
}

async function receive(env: TestEnv, payload: unknown) {
  for (const id of await ingestWebhook(env.ctx, payload)) await processEvent(env.ctx, id);
}

/** Mensagem do celular da equipe: a Evolution manda o eco alguns segundos depois. */
async function teamWrites(env: TestEnv, text: string) {
  await ingestWebhook(env.ctx, inbound(PHONE, text, env.clock.now, { fromMe: true }));
  env.clock.advance(6_000);
  await processPendingEvents(env.ctx);
}

function image(phone: string, at: Date) {
  return {
    event: 'messages.upsert',
    instance: 'caua-01',
    data: {
      key: { remoteJid: `${phone}@s.whatsapp.net`, fromMe: false, id: `IMG${at.getTime()}` },
      pushName: 'Maria Souza',
      message: { imageMessage: { mimetype: 'image/jpeg' }, base64: Buffer.from('imagem-falsa').toString('base64') },
      messageTimestamp: Math.floor(at.getTime() / 1000),
    },
  };
}

/** Lead chega, recebe o 00 e, 2h depois, entra na cadência; depois responde e abre Conversa ativa. */
async function leadInConversation(env: TestEnv, text: string) {
  await receive(env, inbound(PHONE, 'oi, vim da live', env.clock.now));
  env.clock.advance(211_000);
  await schedulerTick(env.ctx);
  await dispatcherTick(env.ctx, { stepDelay: false });
  env.clock.advance(2 * 3_600_000);
  await schedulerTick(env.ctx);
  await env.db`update messages set ai_checked_at = now()`;
  await receive(env, inbound(PHONE, text, env.clock.now));
  expect((await leadByPhone(env.db, PHONE))!.stage).toBe('conversa');
}

async function suggestions(env: TestEnv) {
  return env.db<{ status: string; text: string }[]>`select status, text from ai_suggestions order by created_at`;
}

describe('Atendente IA', () => {
  it('espera 20s sem mensagem nova e lê as mensagens picadas de uma vez só', async () => {
    const { env, ai } = await agentEnv();
    await receive(env, inbound(PHONE, 'oi', env.clock.now));
    env.clock.advance(5_000);
    await receive(env, inbound(PHONE, 'quanto custa?', env.clock.now));
    env.clock.advance(10_000);
    await aiTick(env.ctx);
    expect(ai.count('classificacao')).toBe(0);

    env.clock.advance(11_000);
    await aiTick(env.ctx);
    expect(ai.count('classificacao')).toBe(1);
    const convo = ai.lastUserText('classificacao');
    expect(convo).toContain('oi');
    expect(convo).toContain('quanto custa?');

    await aiTick(env.ctx);
    expect(ai.count('classificacao')).toBe(1);
  });

  it('comprovante em imagem: a IA lê, o lead vira Ganho e abre alerta para conferir na Applyfy', async () => {
    const { env, ai } = await agentEnv();
    await receive(env, image(PHONE, env.clock.now));
    const [msg] = await env.db<{ transcript_status: string }[]>`select transcript_status from messages`;
    expect(msg!.transcript_status).toBe('pending');

    ai.mediaReading = 'COMPROVANTE DE PAGAMENTO: Pix de R$ 295,00 para Shop Center.';
    ai.classification = { comprovante: true, resumo: 'mandou o comprovante do Pix' };
    env.clock.advance(21_000);
    await aiTick(env.ctx);
    expect(ai.count('classificacao')).toBe(0);

    await transcribeTick(env.ctx);
    await aiTick(env.ctx);
    expect(ai.lastUserText('classificacao')).toContain('COMPROVANTE DE PAGAMENTO');
    expect((await leadByPhone(env.db, PHONE))!.stage).toBe('ganho');
    const [alert] = await env.db<{ kind: string; title: string }[]>`select kind, title from alerts where kind = 'purchase'`;
    expect(alert!.title).toContain('comprovante');
  });

  it('lead quente: sobe na fila, a Cibelly recebe WhatsApp com o link e a IA fica quieta até ela pegar ou passar 2h', async () => {
    const { env, ai } = await agentEnv({ cibellyAlertPhone: CIBELLY });
    await env.db`update experts set ai_mode = 'auto' where id = 'caua'`;
    await leadInConversation(env, 'quero pagar, aceita pix?');

    ai.classification = { quente: true, motivo_quente: 'quer pagar no Pix' };
    env.clock.advance(21_000);
    await aiTick(env.ctx);
    let lead = (await leadByPhone(env.db, PHONE))!;
    expect(lead.hot_at).not.toBeNull();
    expect(lead.hot_reason).toBe('quer pagar no Pix');
    expect(ai.lastUserText('resposta')).toContain('Cibelly já vai falar');
    expect((await suggestions(env)).map((s) => s.status)).toEqual(['auto_sent']);

    await notifyTick(env.ctx);
    const ping = env.evo.sent.find((s) => s.number === CIBELLY);
    expect(ping?.text).toContain('Lead quente');
    expect(ping?.text).toContain(`https://crm.teste/conversas/${lead.id}`);

    ai.classification = { quente: true, motivo_quente: 'insistiu' };
    await receive(env, inbound(PHONE, 'oi? alguém?', env.clock.now));
    env.clock.advance(21_000);
    await aiTick(env.ctx);
    expect((await suggestions(env)).map((s) => s.status)).toEqual(['auto_sent', 'pending']);

    env.clock.advance(2 * 3_600_000);
    await schedulerTick(env.ctx);
    lead = (await leadByPhone(env.db, PHONE))!;
    expect(lead.hot_at).toBeNull();
    const [open] = await env.db<{ n: number }[]>`select count(*)::int as n from alerts where kind = 'hot' and resolved_at is null`;
    expect(open!.n).toBe(0);

    ai.classification = {};
    await receive(env, inbound(PHONE, 'e aí?', env.clock.now));
    env.clock.advance(21_000);
    await aiTick(env.ctx);
    expect((await suggestions(env)).map((s) => s.status)).toEqual(['auto_sent', 'pending', 'auto_sent']);
  });

  it('equipe escreveu na última hora: a IA só sugere; com a IA pausada no lead, nem sugere', async () => {
    const { env, ai } = await agentEnv();
    await env.db`update experts set ai_mode = 'auto' where id = 'caua'`;
    await leadInConversation(env, 'tenho uma dúvida');
    await teamWrites(env, 'oi, aqui é da equipe!');
    await receive(env, inbound(PHONE, 'como funciona o fornecedor?', env.clock.now));
    env.clock.advance(21_000);
    await aiTick(env.ctx);
    expect((await suggestions(env)).map((s) => s.status)).toEqual(['pending']);

    await env.db`update leads set ai_paused = true`;
    await receive(env, inbound(PHONE, 'e o prazo de entrega?', env.clock.now));
    env.clock.advance(21_000);
    await aiTick(env.ctx);
    expect(ai.count('classificacao')).toBe(2);
    expect(await suggestions(env)).toHaveLength(1);
  });

  it('contato pessoal sai do comercial antes do 00', async () => {
    const { env, ai } = await agentEnv();
    ai.classification = { pessoal: true, resumo: 'é a mãe do Cauã' };
    await receive(env, inbound(PHONE, 'filho, chego tarde hoje', env.clock.now));
    env.clock.advance(21_000);
    await aiTick(env.ctx);
    expect((await leadByPhone(env.db, PHONE))!.stage).toBe('pessoal');

    env.clock.advance(200_000);
    await schedulerTick(env.ctx);
    await dispatcherTick(env.ctx, { stepDelay: false });
    expect(env.evo.sent).toHaveLength(0);
  });

  it('número da Cibelly ou do suporte escrevendo no chip não vira lead', async () => {
    const { env } = await agentEnv({ cibellyAlertPhone: CIBELLY, supportAlertPhone: SUPORTE });
    await receive(env, inbound(CIBELLY, 'ok, peguei', env.clock.now));
    await receive(env, inbound(SUPORTE, 'respondido', env.clock.now));
    expect(await leadByPhone(env.db, CIBELLY)).toBeNull();
    expect(await leadByPhone(env.db, SUPORTE)).toBeNull();
  });

  it('aluno sem resposta em 10 min recebe um aviso automático (uma vez) e o suporte recebe WhatsApp', async () => {
    const { env } = await agentEnv({ supportAlertPhone: SUPORTE });
    await env.db`insert into customers (phone, name) values (${PHONE}, 'Aluna')`;
    await receive(env, inbound(PHONE, 'não consigo entrar na plataforma', env.clock.now));
    expect((await leadByPhone(env.db, PHONE))!.stage).toBe('aluno');
    await notifyTick(env.ctx);
    expect(env.evo.sent.find((s) => s.number === SUPORTE)?.text).toContain('Aluno/suporte');

    env.clock.advance(5 * 60_000);
    await schedulerTick(env.ctx);
    await dispatcherTick(env.ctx, { stepDelay: false });
    expect(env.evo.sent.filter((s) => s.number === PHONE)).toHaveLength(0);

    env.clock.advance(6 * 60_000);
    await schedulerTick(env.ctx);
    await dispatcherTick(env.ctx, { stepDelay: false });
    await receive(env, inbound(PHONE, 'oi??', env.clock.now));
    env.clock.advance(11 * 60_000);
    await schedulerTick(env.ctx);
    await dispatcherTick(env.ctx, { stepDelay: false });
    const toStudent = env.evo.sent.filter((s) => s.number === PHONE);
    expect(toStudent).toHaveLength(1);
    expect(toStudent[0]!.text).toContain('suporte de alunos');
  });
});

describe('Orquestrador', () => {
  async function arrive(env: TestEnv, phones: string[]) {
    for (const p of phones) await receive(env, inbound(p, 'oi, vim da live', env.clock.now));
    env.clock.advance(211_000);
    await schedulerTick(env.ctx);
  }

  it('fluxo marcado "revisar" não sai: alerta e o lead segue; depois de salvo, volta a sair', async () => {
    const env = await setupEnv();
    await env.db`update flows set needs_review = true where code = '00'`;
    await arrive(env, [PHONE]);
    await dispatcherTick(env.ctx, { stepDelay: false });
    expect(env.evo.sent).toHaveLength(0);
    expect((await leadByPhone(env.db, PHONE))!.stage).toBe('atendimento');
    const [alert] = await env.db<{ kind: string }[]>`select kind from alerts where kind = 'flow_review'`;
    expect(alert).toBeDefined();

    const flow = (await flowByCode(env.db, 'caua', '00'))!;
    const { steps } = (await getFlow(env.db, flow.id))!;
    await saveFlow(env.db, flow.id, { name: flow.name, active: true, steps: steps.map((s) => ({ kind: s.kind, body: s.body, audioId: s.audio_id, delaySeconds: s.delay_seconds })) }, null);
    await arrive(env, ['5511977771111']);
    await dispatcherTick(env.ctx, { stepDelay: false });
    expect(env.evo.sent.map((s) => s.kind)).toEqual(['audio', 'text']);
  });

  it('vários fluxos saem ao mesmo tempo no mesmo chip, respeitando o intervalo entre um início e outro', async () => {
    const env = await setupEnv();
    await arrive(env, ['5511900001111', '5511900002222', '5511900003333']);
    const stats = await dispatcherTick(env.ctx, { stepDelay: false });
    expect(stats.started).toBe(3);
    expect(env.evo.sent).toHaveLength(6);

    await env.db`update instances set min_gap_seconds = 3.5`;
    await arrive(env, ['5511900004444', '5511900005555']);
    expect((await dispatcherTick(env.ctx, { stepDelay: false })).started).toBe(1);
    expect((await dispatcherTick(env.ctx, { stepDelay: false })).started).toBe(0);
    env.clock.advance(3_600);
    expect((await dispatcherTick(env.ctx, { stepDelay: false })).started).toBe(1);
    expect(env.evo.sent).toHaveLength(10);
  });

  it('fluxo interrompido no meio (worker reiniciou) continua de onde parou, sem repetir o áudio', async () => {
    const env = await setupEnv();
    await arrive(env, [PHONE]);
    await env.db`update flow_runs set status = 'sending', steps_sent = 1`;
    expect(await recoverOrphanRuns(env.ctx)).toBe(1);
    await dispatcherTick(env.ctx, { stepDelay: false });
    expect(env.evo.sent.map((s) => s.kind)).toEqual(['text']);
    const [run] = await env.db<RunRow[]>`select * from flow_runs`;
    expect(run).toMatchObject({ status: 'sent', steps_sent: 2 });
  });
});

describe('Analista', () => {
  it('relatório com conversão, funil e números por fluxo; vai no WhatsApp dos números cadastrados', async () => {
    const { env } = await agentEnv({ reportPhones: ['5511933332222'] });
    await receive(env, inbound(PHONE, 'oi, vim da live', env.clock.now));
    await receive(env, inbound('5511977771111', 'oi', env.clock.now));
    env.clock.advance(211_000);
    await schedulerTick(env.ctx);
    await dispatcherTick(env.ctx, { stepDelay: false });
    const sentAt = env.clock.now;
    await env.db`update flow_runs set finished_at = ${sentAt}`;
    env.clock.advance(60_000);
    await receive(env, inbound(PHONE, 'acabei de comprar!', env.clock.now));
    await env.db`update leads set won_at = ${new Date(sentAt.getTime() + 3_600_000)} where phone = ${PHONE}`;

    const from = new Date(Date.now() - 2 * 86_400_000);
    const to = new Date(env.clock.now.getTime() + 86_400_000);
    const data = await buildReport(env.ctx, from, to, 'caua');
    const caua = data.experts[0]!;
    expect(caua).toMatchObject({ newLeads: 2, won: 1, conversionPct: 50 });
    expect(caua.flows).toEqual([{ code: '00', name: 'Áudio + link', sent: 2, replied: 1, optOut: 0, won: 1 }]);
    const text = reportText('Relatório', data);
    expect(text).toContain('50,0% dos leads novos');
    expect(text).toContain('00 Áudio + link: 2 · 1 (50%) · 0 · 1');
    expect(text).toContain('Resultado: Ganho 1');

    const rep = await saveReport(env.ctx, 'manual', from, to);
    expect(await sendReportWhatsapp(env.ctx, rep.id)).toBe(1);
    expect(env.evo.sent.at(-1)).toMatchObject({ number: '5511933332222', kind: 'text' });
  });
});
