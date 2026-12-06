import { d0AnchorFor, flowCodeForTouch, inWindow, jitterFor, resolvePosition, touchTime, triage, FIRST_FLOW_CODE } from '../domain/rules';
import { TRACK_STAGES } from '../domain/stages';
import { errMsg, log } from '../log';
import { addDays, atLocal, localDate, minuteOfDay, parseHHMM } from '../time';
import { flowByCode } from './flows';
import { addEvent, raiseAlert } from './history';
import { cancelPendingRuns, coolDown, getLead, moveToStep, queueMessage, resumeFromConversa, setStage } from './leads';
import { advanceAfterRun, createRun } from './runs';
import { loadSettings, timing, type Settings } from './settings';
import { SYSTEM, type Ctx, type FlowRow, type LeadRow, type RunRow } from './types';

export async function schedulerTick(ctx: Ctx) {
  const s = await loadSettings(ctx.db);
  const now = ctx.now();
  return {
    first: await scheduleFirstFlows(ctx, s, now),
    triage: await triageHotLeads(ctx, s, now),
    stalled: await resumeStalled(ctx, s, now),
    touches: await scheduleDueTouches(ctx, s, now),
    expired: await expireRuns(ctx, s, now),
    cooled: await coolHotLeads(ctx, s, now),
    students: await ackStudents(ctx, s, now),
  };
}

/** Fluxo marcado "revisar" (rascunho do doc de copies) não sai até alguém abrir e salvar. */
async function reviewAlert(db: Ctx['db'], flow: FlowRow, now: Date) {
  const [e] = await db<{ name: string }[]>`select name from experts where id = ${flow.expert_id}`;
  await raiseAlert(db, {
    kind: 'flow_review',
    severity: 'warn',
    title: `Fluxo ${flow.code} (${e?.name ?? flow.expert_id}) está marcado para revisar e não está saindo`,
    body: 'Abra o fluxo na tela Fluxos, confira as mensagens e o áudio e clique em Salvar. Depois de salvo, ele volta a sair.',
    dedupeKey: `review:${flow.id}:${localDate(now)}`,
  });
}

/** Cada lead trancado na sua própria transação: entrada de mensagem e agendador nunca mexem no mesmo lead ao mesmo tempo. */
async function eachLocked(ctx: Ctx, ids: string[], fn: (lead: LeadRow, tx: Ctx['db']) => Promise<void>): Promise<number> {
  let n = 0;
  for (const id of ids) {
    try {
      await ctx.db.begin(async (tx) => {
        const [lead] = await tx<LeadRow[]>`select * from leads where id = ${id} for update skip locked`;
        if (!lead) return;
        await fn(lead, tx as unknown as Ctx['db']);
        n++;
      });
    } catch (e) {
      log.error('agendador: erro no lead', { lead: id, error: errMsg(e) });
    }
  }
  return n;
}

/** 00 (áudio + link): 3min30 depois da primeira mensagem do lead. */
async function scheduleFirstFlows(ctx: Ctx, s: Settings, now: Date) {
  const due = new Date(now.getTime() - s.firstFlowDelaySeconds * 1000);
  const rows = await ctx.db<{ id: string }[]>`
    select l.id from leads l
    where l.stage = 'novo' and l.first_inbound_at <= ${due}
      and not exists (select 1 from flow_runs r join flows f on f.id = r.flow_id where r.lead_id = l.id and f.code = ${FIRST_FLOW_CODE})
    order by l.first_inbound_at limit 100`;
  return eachLocked(ctx, rows.map((r) => r.id), async (lead, tx) => {
    if (lead.stage !== 'novo') return;
    const flow = await flowByCode(tx, lead.expert_id, FIRST_FLOW_CODE);
    if (!flow || !flow.active || flow.needs_review) {
      if (flow?.needs_review) await reviewAlert(tx, flow, now);
      await setStage(tx, lead, 'atendimento', {}, SYSTEM, flow?.needs_review ? 'fluxo 00 marcado para revisar: não saiu' : 'sem fluxo 00 ativo');
      return;
    }
    const { run } = await createRun(tx, s, lead, flow, FIRST_FLOW_CODE, now);
    if (run?.status === 'skipped') await advanceAfterRun(tx, s, lead, run, now);
  });
}

/** Fim das 2h da Cibelly: triagem E1/E2 e entrada na cadência (D0 no dia seguinte, 10h). */
async function triageHotLeads(ctx: Ctx, s: Settings, now: Date) {
  const rows = await ctx.db<{ id: string }[]>`
    select id from leads where stage in ('novo', 'atendimento') and hot_until <= ${now} order by hot_until limit 100`;
  return eachLocked(ctx, rows.map((r) => r.id), async (lead, tx) => {
    if (lead.stage !== 'novo' && lead.stage !== 'atendimento') return;
    await cancelPendingRuns(tx, lead.id, 'passaram as 2h do 1º atendimento');
    const [inbound] = await tx<{ n: number }[]>`select count(*)::int as n from messages where lead_id = ${lead.id} and direction = 'in'`;
    const t = triage({ inboundCount: inbound?.n ?? 0, lastInboundAt: lead.last_inbound_at, now, activeMinutes: s.activeConversationMinutes });
    const anchor = d0AnchorFor(lead.first_inbound_at ?? lead.created_at);
    if (t.conversa) {
      await setStage(tx, lead, 'conversa', { estagio: 'E3', track: 'cadencia', track_anchor: anchor, track_step: 0, next_touch_at: null, resume_stage: 'd0' }, SYSTEM, 'triagem: ainda conversando');
      return;
    }
    const [withE] = await tx<LeadRow[]>`update leads set estagio = ${t.estagio} where id = ${lead.id} returning *`;
    await moveToStep(tx, s, withE!, 'cadencia', anchor, 0, now, SYSTEM);
    await addEvent(tx, lead.id, 'note', SYSTEM, { detail: `triagem: ${t.estagio === 'E1' ? 'E1 (nunca respondeu)' : 'E2 (respondeu e sumiu)'}` });
  });
}

/** Conversa parada há 24h volta para o toque da cadência em que estava. */
async function resumeStalled(ctx: Ctx, s: Settings, now: Date) {
  const limit = new Date(now.getTime() - s.conversaStallHours * 3_600_000);
  const rows = await ctx.db<{ id: string }[]>`
    select id from leads where stage = 'conversa' and coalesce(last_message_at, stage_changed_at) <= ${limit} limit 100`;
  return eachLocked(ctx, rows.map((r) => r.id), async (lead, tx) => {
    if (lead.stage !== 'conversa') return;
    await resumeFromConversa(tx, s, lead, now, SYSTEM);
  });
}

function nextDayStart(now: Date): Date {
  return atLocal(addDays(localDate(now), 1), '00:05');
}

/** Toques da cadência, reativação e nutrição que chegaram na hora. */
async function scheduleDueTouches(ctx: Ctx, s: Settings, now: Date) {
  const rows = await ctx.db<{ id: string }[]>`
    select id from leads
    where next_touch_at <= ${now} and track is not null and stage = any(${ctx.db.array([...TRACK_STAGES])}::text[])
    order by next_touch_at limit 300`;
  return eachLocked(ctx, rows.map((r) => r.id), async (lead, tx) => {
    if (!lead.track || !lead.track_anchor || lead.track_step === null || !lead.next_touch_at || lead.next_touch_at > now) return;
    const res = resolvePosition(lead.track, lead.track_anchor, lead.track_step, now);
    const reason = s.sendMode === 'off' ? 'envios desligados' : 'janela perdida';
    if (res.skipped.length || !res.position) {
      await moveToStep(tx, s, lead, lead.track, lead.track_anchor, lead.track_step, now, SYSTEM, reason);
      return;
    }
    const pos = res.position;
    const at = touchTime(pos.dueDate, timing(s), jitterFor(lead.id, s.spreadMinutes), lead.last_outbound_at);
    if (at > now) {
      await tx`update leads set next_touch_at = ${at} where id = ${lead.id}`;
      return;
    }
    if (!inWindow(now, s)) {
      const [sh, sm] = parseHHMM(s.windowStart);
      const next = minuteOfDay(now) < sh * 60 + sm ? atLocal(localDate(now), s.windowStart) : nextDayStart(now);
      await tx`update leads set next_touch_at = ${next} where id = ${lead.id}`;
      return;
    }
    if (s.sendMode === 'off') {
      await tx`update leads set next_touch_at = ${nextDayStart(now)} where id = ${lead.id}`;
      return;
    }
    const code = flowCodeForTouch(pos.key, lead);
    const flow = code ? await flowByCode(tx, lead.expert_id, code) : null;
    if (!code || !flow || !flow.active || flow.needs_review) {
      if (flow?.needs_review) await reviewAlert(tx, flow, now);
      const why = flow?.needs_review ? 'marcado para revisar' : 'inexistente ou desativado';
      if (code) await addEvent(tx, lead.id, 'touch_skipped', SYSTEM, { detail: `${pos.key.toUpperCase()} pulado: fluxo ${code} ${why}` });
      await moveToStep(tx, s, lead, lead.track, lead.track_anchor, pos.step + 1, now, SYSTEM);
      return;
    }
    const { run, existing } = await createRun(tx, s, lead, flow, pos.key, now);
    if (run) {
      await tx`update leads set next_touch_at = null where id = ${lead.id}`;
      return;
    }
    if (existing && (existing.status === 'sent' || existing.status === 'skipped')) {
      await addEvent(tx, lead.id, 'touch_skipped', SYSTEM, { detail: `${pos.key.toUpperCase()} pulado: fluxo ${code} já foi enviado antes` });
      await moveToStep(tx, s, lead, lead.track, lead.track_anchor, pos.step + 1, now, SYSTEM);
      return;
    }
    await tx`update leads set next_touch_at = null where id = ${lead.id}`;
  });
}

/** Disparos que perderam o dia, 00 velho demais e envio travado no meio. */
async function expireRuns(ctx: Ctx, s: Settings, now: Date) {
  const today = localDate(now);
  const stale = await ctx.db<RunRow[]>`
    update flow_runs set status = 'cancelled', skip_reason = 'janela perdida', finished_at = now()
    where status in ('scheduled', 'awaiting_approval') and touch not in ('00', 'manual') and touch_date < ${today}
    returning *`;
  for (const r of stale) {
    await ctx.db`update leads set next_touch_at = ${now} where id = ${r.lead_id} and track is not null and next_touch_at is null and stage = any(${ctx.db.array([...TRACK_STAGES])}::text[])`;
  }

  const maxAge = new Date(now.getTime() - s.firstFlowMaxAgeMinutes * 60_000);
  const old = await ctx.db<RunRow[]>`
    update flow_runs r set status = 'skipped', skip_reason = 'passou do tempo do 1º contato', finished_at = now()
    from leads l
    where r.lead_id = l.id and r.touch = '00' and r.status in ('scheduled', 'awaiting_approval') and l.first_inbound_at < ${maxAge}
    returning r.*`;
  await eachLocked(ctx, old.map((r) => r.lead_id), async (lead, tx) => {
    await advanceAfterRun(tx, s, lead, { touch: '00' }, now);
  });

  await ctx.db`
    update flow_runs set status = 'cancelled', skip_reason = 'disparo manual não saiu no dia', finished_at = now()
    where status = 'scheduled' and touch = 'manual' and touch_date < ${today}`;

  const stuck = await ctx.db<RunRow[]>`
    update flow_runs set status = 'failed', last_error = 'envio interrompido no meio (worker reiniciou?)', finished_at = now()
    where status = 'sending' and started_at < ${new Date(now.getTime() - 15 * 60_000)}
    returning *`;
  for (const r of stuck) {
    await raiseAlert(ctx.db, {
      kind: 'send_failed',
      severity: 'warn',
      title: 'Envio de fluxo interrompido no meio',
      body: `${r.steps_sent} mensagem(ns) já tinham saído. Confira a conversa antes de reenviar.`,
      leadId: r.lead_id,
      dedupeKey: `stuck:${r.id}`,
    });
  }
  return { stale: stale.length, old00: old.length, stuck: stuck.length };
}

/** Lead quente que a Cibelly não pegou a tempo: sai da fila quente e a IA volta a responder. */
async function coolHotLeads(ctx: Ctx, s: Settings, now: Date) {
  const limit = new Date(now.getTime() - s.hotHandoffMinutes * 60_000);
  const rows = await ctx.db<{ id: string }[]>`select id from leads where hot_at <= ${limit} order by hot_at limit 100`;
  return eachLocked(ctx, rows.map((r) => r.id), async (lead, tx) => {
    if (!lead.hot_at || lead.hot_at > limit) return;
    await coolDown(tx, lead, SYSTEM, `ninguém pegou o lead quente em ${s.hotHandoffMinutes} min: a IA volta a responder`);
  });
}

/** Aluno que escreveu no comercial e ficou sem resposta: um aviso de que o suporte já foi chamado (uma vez por dia). */
async function ackStudents(ctx: Ctx, s: Settings, now: Date) {
  if (s.sendMode !== 'live' || s.studentAckMinutes <= 0) return 0;
  const due = new Date(now.getTime() - s.studentAckMinutes * 60_000);
  const rows = await ctx.db<{ id: string }[]>`
    select l.id from leads l join experts e on e.id = l.expert_id and e.support_alert
    where l.stage = 'aluno' and l.last_message_dir = 'in'
      and l.last_inbound_at <= ${due} and l.last_inbound_at > ${new Date(now.getTime() - 86_400_000)}
      and not exists (
        select 1 from messages m where m.lead_id = l.id and m.direction = 'out' and m.origin = 'sistema' and m.created_at > now() - interval '1 day')
    limit 50`;
  return eachLocked(ctx, rows.map((r) => r.id), async (lead, tx) => {
    if (lead.stage !== 'aluno' || lead.last_message_dir !== 'in') return;
    await queueMessage(tx, lead, s.studentAckText, 'sistema');
    await addEvent(tx, lead.id, 'note', SYSTEM, { detail: 'aviso automático ao aluno: o suporte já foi chamado' });
  });
}

export interface BatchResult {
  batchId: string | null;
  leads: number;
}

/** Lote de reativação: toque 1 hoje, variantes A/B/C em rodízio. */
export async function createBatch(
  ctx: Ctx,
  s: Settings,
  expertId: string,
  leadIds: string[],
  kind: 'auto' | 'manual',
  segment: string,
  userId: string | null,
): Promise<BatchResult> {
  if (!leadIds.length) return { batchId: null, leads: 0 };
  const now = ctx.now();
  const today = localDate(now);
  return (await ctx.db.begin(async (tx) => {
    const [batch] = await tx<{ id: string }[]>`
      insert into batches (expert_id, kind, segment, size, start_date, created_by)
      values (${expertId}, ${kind}, ${segment}, ${leadIds.length}, ${today}, ${userId}) returning id`;
    const variants = ['A', 'B', 'C'] as const;
    let i = 0;
    for (const id of leadIds) {
      const lead = await getLead(tx, id, true);
      if (!lead || lead.stage !== 'encerrado') continue;
      const variant = variants[i++ % 3]!;
      const [l] = await tx<LeadRow[]>`
        update leads set batch_id = ${batch!.id}, variant = ${variant}, reactivated_at = now() where id = ${id} returning *`;
      await moveToStep(tx, s, l!, 'reativacao', today, 0, now, userId ? { name: 'lote manual', userId } : SYSTEM);
    }
    await tx`update batches set size = ${i} where id = ${batch!.id}`;
    return { batchId: batch!.id, leads: i };
  })) as BatchResult;
}

export const SEGMENTS = {
  '<30': [0, 30],
  '30-90': [30, 90],
  '>90': [90, 100000],
} as const;

export async function reactivationCandidates(ctx: Ctx, expertId: string, segment: keyof typeof SEGMENTS, limit: number): Promise<string[]> {
  const now = ctx.now();
  const [minDays, maxDays] = SEGMENTS[segment];
  const rows = await ctx.db<{ id: string }[]>`
    select l.id from leads l
    where l.expert_id = ${expertId} and l.stage = 'encerrado' and l.opted_out_at is null
      and (l.reactivated_at is null or l.reactivated_at < ${new Date(now.getTime() - 30 * 86_400_000)})
      and coalesce(l.closed_at, l.created_at) <= ${new Date(now.getTime() - minDays * 86_400_000)}
      and coalesce(l.closed_at, l.created_at) > ${new Date(now.getTime() - maxDays * 86_400_000)}
      and not exists (select 1 from customers c where c.phone = l.phone)
    order by coalesce(l.closed_at, l.created_at) limit ${limit}`;
  return rows.map((r) => r.id);
}

/** Uma vez por dia: quem está no Encerrado há 5 dias sem contato entra num lote automático (uma vez por lead). */
export async function autoReactivationTick(ctx: Ctx): Promise<{ created: number } | { skipped: string }> {
  const s = await loadSettings(ctx.db);
  const now = ctx.now();
  if (!s.autoReactivation) return { skipped: 'reativação automática desligada' };
  if (s.sendMode === 'off') return { skipped: 'envios desligados' };
  if (minuteOfDay(now) < parseHHMM(s.cadenceTime)[0] * 60 - 60) return { skipped: 'antes do horário' };
  const today = localDate(now);
  const [state] = await ctx.db<{ last_result: { date?: string } | null }[]>`select last_result from worker_state where job = 'reactivation_daily'`;
  if (state?.last_result?.date === today) return { skipped: 'já rodou hoje' };
  const limit = new Date(now.getTime() - s.reactivationAfterDays * 86_400_000);
  const experts = await ctx.db<{ id: string }[]>`select id from experts order by id`;
  let created = 0;
  for (const e of experts) {
    const rows = await ctx.db<{ id: string }[]>`
      select l.id from leads l
      where l.expert_id = ${e.id} and l.stage = 'encerrado' and l.reactivated_at is null and l.opted_out_at is null
        and coalesce(l.closed_at, l.created_at) <= ${limit}
        and coalesce(l.last_message_at, l.created_at) <= ${limit}
        and not exists (select 1 from customers c where c.phone = l.phone)
      order by coalesce(l.closed_at, l.created_at) limit ${s.reactivationBatchMax}`;
    const r = await createBatch(ctx, s, e.id, rows.map((x) => x.id), 'auto', 'auto', null);
    created += r.leads;
  }
  await ctx.db`
    insert into worker_state (job, last_run_at, last_ok_at, last_result) values ('reactivation_daily', now(), now(), ${ctx.db.json({ date: today, created } as never)})
    on conflict (job) do update set last_run_at = now(), last_ok_at = now(), last_result = excluded.last_result`;
  return { created };
}

