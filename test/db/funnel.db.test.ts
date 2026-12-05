import { describe, expect, it } from 'vitest';
import { setVariables, flowByCode } from '../../src/services/flows';
import { dispatcherTick } from '../../src/services/dispatcher';
import { ingestWebhook, processEvent } from '../../src/services/inbound';
import { approveRun, createRun } from '../../src/services/runs';
import { loadSettings } from '../../src/services/settings';
import { schedulerTick } from '../../src/services/scheduler';
import type { RunRow } from '../../src/services/types';
import { addDays, atLocal, localDate } from '../../src/time';
import { inbound, leadByPhone, setupEnv, type TestEnv } from './helpers';

const PHONE = '5511988887777';
const WEEK_VARS = { HORÁRIO: '20h', 'TEMA DA LIVE': 'uma venda de R$ 300', 'LINK DA LIVE': 'https://youtube.com/live/abc' };

async function receive(env: TestEnv, payload: unknown) {
  for (const id of await ingestWebhook(env.ctx, payload)) await processEvent(env.ctx, id);
}

async function runsOf(env: TestEnv, phone = PHONE) {
  return env.db<(RunRow & { code: string })[]>`
    select r.*, f.code from flow_runs r join flows f on f.id = r.flow_id join leads l on l.id = r.lead_id
    where l.phone = ${phone} order by r.created_at`;
}

/** Lead escreve às 14h, o 00 sai 3min30 depois. */
async function arriveAndFirstContact(env: TestEnv, phone = PHONE) {
  await receive(env, inbound(phone, 'oi, vim da live', env.clock.now));
  env.clock.advance(211_000);
  await schedulerTick(env.ctx);
  await dispatcherTick(env.ctx, { stepDelay: false });
}

/** Passa das 2h do 1º atendimento: triagem e entrada na cadência. */
async function toCadence(env: TestEnv, phone = PHONE) {
  await arriveAndFirstContact(env, phone);
  env.clock.advance(2 * 3_600_000);
  await schedulerTick(env.ctx);
  return (await leadByPhone(env.db, phone))!;
}

describe('jornada do lead', () => {
  it('lead novo pelo WhatsApp recebe o 00 (áudio + link) 3min30 depois e vai para o 1º atendimento', async () => {
    const env = await setupEnv();
    await receive(env, inbound(PHONE, 'oi, vim da live', env.clock.now));
    let lead = await leadByPhone(env.db, PHONE);
    expect(lead).toMatchObject({ stage: 'novo', push_name: 'Maria Souza', unread_count: 1, instance_id: 'caua-01' });

    env.clock.advance(100_000);
    await schedulerTick(env.ctx);
    expect(await runsOf(env)).toHaveLength(0);

    env.clock.advance(111_000);
    await schedulerTick(env.ctx);
    expect((await runsOf(env)).map((r) => [r.code, r.status])).toEqual([['00', 'scheduled']]);

    await dispatcherTick(env.ctx, { stepDelay: false });
    expect(env.evo.sent.map((s) => [s.kind, s.number])).toEqual([
      ['audio', PHONE],
      ['text', PHONE],
    ]);
    expect(env.evo.sent[1]!.text).toBe('https://shopcenter.cloud/r/dy4ki0h');
    lead = await leadByPhone(env.db, PHONE);
    expect(lead!.stage).toBe('atendimento');
    expect((await runsOf(env))[0]!.status).toBe('sent');
  });

  it('a mesma mensagem reenviada pela Evolution não duplica nada', async () => {
    const env = await setupEnv();
    const payload = inbound(PHONE, 'oi', env.clock.now);
    await receive(env, payload);
    await receive(env, payload);
    const [count] = await env.db<{ n: number }[]>`select count(*)::int as n from messages`;
    expect(count!.n).toBe(1);
    expect((await leadByPhone(env.db, PHONE))!.unread_count).toBe(1);
  });

  it('depois das 2h, quem só mandou uma mensagem vira E1 e entra no D0 do dia seguinte a partir das 10h', async () => {
    const env = await setupEnv();
    const arrival = env.clock.now;
    const lead = await toCadence(env);
    expect(lead).toMatchObject({ stage: 'd0', estagio: 'E1', track: 'cadencia', track_step: 0 });
    expect(lead.track_anchor).toBe(addDays(localDate(arrival), 1));
    expect(localDate(lead.next_touch_at!)).toBe(addDays(localDate(arrival), 1));
    expect(lead.next_touch_at!.getTime()).toBeGreaterThanOrEqual(atLocal(addDays(localDate(arrival), 1), '10:00').getTime());
    expect(lead.next_touch_at!.getTime() - lead.last_outbound_at!.getTime()).toBeGreaterThanOrEqual(20 * 3_600_000);
  });

  it('D0 sai com as variáveis da semana e o nome do lead; o lead anda para o D1', async () => {
    const env = await setupEnv();
    let lead = await toCadence(env);
    await setVariables(env.db, 'caua', WEEK_VARS, null);
    env.clock.set(lead.next_touch_at!);
    await schedulerTick(env.ctx);
    await dispatcherTick(env.ctx, { stepDelay: false });
    const texts = env.evo.sent.slice(2).map((s) => s.text);
    expect(texts).toEqual([
      'Maria, hoje às 20h eu vou vender na Shopee ao vivo.',
      'Sem estoque. Sem comprar produto antes. Você vai ver uma venda de R$ 300 acontecendo na tela.',
      'Link: https://youtube.com/live/abc. Vai estar lá?',
    ]);
    lead = (await leadByPhone(env.db, PHONE))!;
    expect(lead.stage).toBe('d1');
    expect(localDate(lead.next_touch_at!)).toBe(addDays(lead.track_anchor!, 1));
  });

  it('sem as variáveis da semana o fluxo não sai: falha com alerta e tenta de novo depois', async () => {
    const env = await setupEnv();
    const lead = await toCadence(env);
    env.clock.set(lead.next_touch_at!);
    await schedulerTick(env.ctx);
    await dispatcherTick(env.ctx, { stepDelay: false });
    expect(env.evo.sent).toHaveLength(2);
    const runs = await runsOf(env);
    expect(runs.at(-1)).toMatchObject({ code: '01', status: 'failed' });
    expect(runs.at(-1)!.last_error).toContain('HORÁRIO');
    const [alert] = await env.db<{ kind: string }[]>`select kind from alerts where resolved_at is null`;
    expect(alert?.kind).toBe('variables');
    const after = (await leadByPhone(env.db, PHONE))!;
    expect(after.stage).toBe('d0');
    expect(after.next_touch_at!.getTime()).toBe(env.clock.now.getTime() + 60 * 60_000);
  });

  it('lead que responde sai da cadência (Conversa ativa) e, 24h parado, volta para o toque em que estava', async () => {
    const env = await setupEnv();
    await toCadence(env);
    await setVariables(env.db, 'caua', WEEK_VARS, null);
    await receive(env, inbound(PHONE, 'quanto custa?', env.clock.now));
    let lead = (await leadByPhone(env.db, PHONE))!;
    expect(lead).toMatchObject({ stage: 'conversa', resume_stage: 'd0', estagio: 'E3', next_touch_at: null });

    env.clock.advance(25 * 3_600_000);
    await schedulerTick(env.ctx);
    lead = (await leadByPhone(env.db, PHONE))!;
    expect(lead.stage).toBe('d0');
    expect((await runsOf(env)).at(-1)).toMatchObject({ code: '01', status: 'scheduled' });
  });

  it('pedido para parar: vai para Saiu, cancela o que estava na fila e manda a despedida (modo ao vivo)', async () => {
    const env = await setupEnv();
    await arriveAndFirstContact(env);
    await receive(env, inbound(PHONE, 'para de me mandar mensagem', env.clock.now));
    const lead = (await leadByPhone(env.db, PHONE))!;
    expect(lead.stage).toBe('fora');
    expect(lead.opted_out_at).not.toBeNull();
    await dispatcherTick(env.ctx, { stepDelay: false });
    const s = await loadSettings(env.db);
    expect(env.evo.sent.at(-1)!.text).toBe(s.farewellText);
  });

  it('envios desligados: nada sai, o 00 fica como pulado e o lead segue o funil', async () => {
    const env = await setupEnv({ sendMode: 'off' });
    await arriveAndFirstContact(env);
    expect(env.evo.sent).toHaveLength(0);
    expect((await runsOf(env)).map((r) => [r.code, r.status, r.skip_reason])).toEqual([['00', 'skipped', 'envios desligados']]);
    expect((await leadByPhone(env.db, PHONE))!.stage).toBe('atendimento');
  });

  it('modo aprovação: o 00 espera aprovação e só sai depois de aprovado', async () => {
    const env = await setupEnv({ sendMode: 'approval' });
    await arriveAndFirstContact(env);
    expect(env.evo.sent).toHaveLength(0);
    const [run] = await runsOf(env);
    expect(run!.status).toBe('awaiting_approval');
    const [user] = await env.db<{ id: string }[]>`
      insert into users (username, name, role, password_hash) values ('pedro', 'Pedro', 'admin', 'x') returning id`;
    expect(await approveRun(env.db, run!.id, user!.id, env.clock.now)).toBe(true);
    await dispatcherTick(env.ctx, { stepDelay: false });
    expect(env.evo.sent.map((s) => s.kind)).toEqual(['audio', 'text']);
  });

  it('o mesmo fluxo nunca sai duas vezes para o mesmo lead', async () => {
    const env = await setupEnv();
    await arriveAndFirstContact(env);
    const lead = (await leadByPhone(env.db, PHONE))!;
    const flow = (await flowByCode(env.db, 'caua', '04'))!;
    const s = await loadSettings(env.db);
    const first = await createRun(env.db, s, lead, flow, 'manual', env.clock.now, { manual: true });
    expect(first.run).not.toBeNull();
    const second = await createRun(env.db, s, lead, flow, 'manual', env.clock.now, { manual: true });
    expect(second.run).toBeNull();
    expect(second.existing?.id).toBe(first.run!.id);
  });

  it('número da lista de compradores entra como Aluno com alerta de suporte; número da equipe não vira lead', async () => {
    const env = await setupEnv();
    await env.db`insert into customers (phone, name) values ('5511977776666', 'Aluno Antigo')`;
    await receive(env, inbound('5511977776666', 'oi, preciso de ajuda', env.clock.now));
    expect((await leadByPhone(env.db, '5511977776666'))!.stage).toBe('aluno');
    const [alert] = await env.db<{ kind: string }[]>`select kind from alerts`;
    expect(alert?.kind).toBe('support');

    await receive(env, inbound('5598985234391', 'teste da equipe', env.clock.now));
    expect(await leadByPhone(env.db, '5598985234391')).toBeNull();
  });

  it('lead que diz que comprou vira Ganho e abre alerta para conferir na Applyfy', async () => {
    const env = await setupEnv();
    await toCadence(env);
    await receive(env, inbound(PHONE, 'acabei de comprar!', env.clock.now));
    const lead = (await leadByPhone(env.db, PHONE))!;
    expect(lead.stage).toBe('ganho');
    const [alert] = await env.db<{ kind: string }[]>`select kind from alerts where resolved_at is null`;
    expect(alert?.kind).toBe('purchase');
  });
});
