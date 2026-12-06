import { gapOk, inWindow, touchAt } from '../domain/rules';
import { CLOSED_STAGES, STAGES } from '../domain/stages';
import { errMsg, log } from '../log';
import { atLocal, localDate, minuteOfDay, parseHHMM } from '../time';
import { renderSteps, getFlow, variablesFor } from './flows';
import { addEvent, raiseAlert } from './history';
import { getExpert, getLead, isCustomer, markWon } from './leads';
import { sendAudioNow, sendTarget, sendTextNow } from './outbound';
import { advanceAfterRun, TOUCH_LABEL } from './runs';
import { loadSettings, type Settings } from './settings';
import { SYSTEM, type Ctx, type FlowRow, type InstanceRow, type LeadRow, type RunRow } from './types';
import { aiGate } from './ai';

type Outcome = 'sent' | 'skipped' | 'cancelled' | 'postponed' | 'failed';
type Decision =
  | { kind: 'go' }
  | { kind: 'skip'; reason: string }
  | { kind: 'cancel'; reason: string; won?: boolean }
  | { kind: 'postpone'; until: Date; reason: string };

/** Fluxos saindo ao mesmo tempo por chip, como no Zapdata: um começa a cada min_gap_seconds, até este limite. */
export const MAX_PARALLEL_PER_CHIP = 5;

const flights = new Map<string, { runs: Set<Promise<unknown>>; lastStart: number }>();
const others = new Set<Promise<unknown>>();
const wakers = new Set<() => void>();
let stopping = false;
let queueBusy = false;

function flightOf(instanceId: string) {
  let f = flights.get(instanceId);
  if (!f) flights.set(instanceId, (f = { runs: new Set(), lastStart: 0 }));
  return f;
}

/** Espera entre mensagens do fluxo; acorda na hora se o worker estiver encerrando. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      wakers.delete(done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    wakers.add(done);
  });
}

/** Encerramento: nenhum fluxo começa, os que estão saindo param entre uma mensagem e outra e voltam para a fila. */
export async function drainDispatcher(timeoutMs: number) {
  stopping = true;
  for (const w of [...wakers]) w();
  const all = [...others, ...[...flights.values()].flatMap((f) => [...f.runs])];
  await Promise.race([Promise.allSettled(all), new Promise((r) => setTimeout(r, timeoutMs))]);
}

/** Na subida do worker: disparo que ficou em "enviando" (worker morreu no meio) continua de onde parou. */
export async function recoverOrphanRuns(ctx: Ctx): Promise<number> {
  const rows = await ctx.db`
    update flow_runs set status = 'scheduled', scheduled_for = ${ctx.now()}, last_error = 'retomado depois de reiniciar o worker'
    where status = 'sending' returning id`;
  return rows.length;
}

export async function dispatcherTick(ctx: Ctx, opts: { stepDelay?: boolean; background?: boolean } = {}) {
  const stats: Record<Outcome | 'queued' | 'started', number> = { sent: 0, skipped: 0, cancelled: 0, postponed: 0, failed: 0, queued: 0, started: 0 };
  if (stopping) return stats;
  const s = await loadSettings(ctx.db);
  const stepDelay = opts.stepDelay !== false;

  if (!opts.background) stats.queued = await sendQueuedMessages(ctx);
  else if (!queueBusy) {
    queueBusy = true;
    const p = sendQueuedMessages(ctx)
      .catch((e) => log.error('erro nas mensagens da fila', { error: errMsg(e) }))
      .finally(() => {
        queueBusy = false;
        others.delete(p);
      });
    others.add(p);
  }

  const deliveries: Promise<Outcome>[] = [];
  const instances = await ctx.db<InstanceRow[]>`select * from instances order by id`;
  for (const inst of instances) {
    if (inst.status !== 'open' || !inst.sending_enabled) continue;
    const f = flightOf(inst.id);
    while (!stopping && f.runs.size < MAX_PARALLEL_PER_CHIP) {
      const now = ctx.now();
      const elapsed = now.getTime() - f.lastStart;
      if (elapsed >= 0 && elapsed < inst.min_gap_seconds * 1000) break;
      const run = await claimRun(ctx, inst.id, now);
      if (!run) break;
      f.lastStart = now.getTime();
      stats.started++;
      const p: Promise<Outcome> = deliverSafely(ctx, s, inst, run, stepDelay).finally(() => f.runs.delete(p));
      f.runs.add(p);
      deliveries.push(p);
    }
  }
  if (!opts.background) for (const r of await Promise.all(deliveries)) stats[r]++;
  return stats;
}

/** Mensagens avulsas na fila (despedida do opt-out, resposta automática da IA, aviso ao aluno). */
type QueuedMessage = { id: string; lead_id: string; body: string; origin: 'sistema' | 'ia'; sent_by: string | null };

async function sendQueuedMessages(ctx: Ctx): Promise<number> {
  const queued = await ctx.db.begin(async (tx) => {
    const rows = await tx<QueuedMessage[]>`
      select id, lead_id, body, origin, sent_by from messages
      where status = 'queued' order by created_at limit 10 for update skip locked`;
    if (rows.length) await tx`update messages set status = 'pending' where id = any(${tx.array(rows.map((r) => r.id))}::uuid[])`;
    return rows;
  });
  const byLead = new Map<string, QueuedMessage[]>();
  for (const m of queued) byLead.set(m.lead_id, [...(byLead.get(m.lead_id) ?? []), m]);
  let sent = 0;
  await Promise.all(
    [...byLead.values()].map(async (msgs) => {
      for (const m of msgs) {
        const lead = await getLead(ctx.db, m.lead_id);
        try {
          if (!lead) throw new Error('lead apagado');
          if (m.origin === 'ia' && CLOSED_STAGES.includes(lead.stage)) throw new Error(`lead em ${STAGES[lead.stage].label}`);
          await sendTextNow(ctx, lead, m.body, { origin: m.origin, userId: m.sent_by, queuedId: m.id });
          sent++;
        } catch (e) {
          await ctx.db`update messages set status = 'failed', error = ${errMsg(e)} where id = ${m.id}`;
        }
      }
    }),
  );
  return sent;
}

/** Próximo disparo do chip. Nunca dois fluxos ao mesmo tempo para o mesmo lead. */
async function claimRun(ctx: Ctx, instanceId: string, now: Date): Promise<RunRow | null> {
  return (await ctx.db.begin(async (tx) => {
    const [run] = await tx<RunRow[]>`
      select * from flow_runs r
      where r.instance_id = ${instanceId} and r.status = 'scheduled' and r.scheduled_for <= ${now}
        and not exists (select 1 from flow_runs x where x.lead_id = r.lead_id and x.status = 'sending')
      order by (r.touch = '00') desc, (r.touch = 'manual') desc, r.scheduled_for
      limit 1 for update skip locked`;
    if (!run) return null;
    await tx`update flow_runs set status = 'sending', started_at = now(), attempts = attempts + 1 where id = ${run.id}`;
    return run;
  })) as RunRow | null;
}

async function deliverSafely(ctx: Ctx, s: Settings, inst: InstanceRow, run: RunRow, stepDelay: boolean): Promise<Outcome> {
  const now = ctx.now();
  try {
    return await deliverRun(ctx, s, inst, run, stepDelay);
  } catch (e) {
    const error = errMsg(e);
    log.error('erro no disparo', { instance: inst.id, run: run.id, error });
    try {
      await ctx.db`update flow_runs set status = 'failed', last_error = ${error}, finished_at = now() where id = ${run.id}`;
      await ctx.db`update leads set next_touch_at = ${new Date(ctx.now().getTime() + 30 * 60_000)} where id = ${run.lead_id} and track is not null`;
      await raiseAlert(ctx.db, {
        kind: 'send_failed',
        severity: 'warn',
        title: `Falha ao enviar fluxo pelo chip ${inst.label}`,
        body: error,
        leadId: run.lead_id,
        instanceId: inst.id,
        dedupeKey: `send_failed:${inst.id}:${localDate(now)}`,
      });
    } catch (e2) {
      log.error('não deu para registrar a falha do disparo', { run: run.id, error: errMsg(e2) });
    }
    return 'failed';
  }
}

async function guard(ctx: Ctx, s: Settings, inst: InstanceRow, run: RunRow, lead: LeadRow | null, flow: FlowRow | null, now: Date): Promise<Decision> {
  if (!lead) return { kind: 'cancel', reason: 'lead apagado' };
  if (!flow || !flow.active) return { kind: 'skip', reason: 'fluxo desativado' };
  const resuming = run.steps_sent > 0;
  if (flow.needs_review && run.touch !== 'manual' && !resuming) return { kind: 'skip', reason: 'fluxo marcado para revisar' };
  if (CLOSED_STAGES.includes(lead.stage)) return { kind: 'cancel', reason: `lead em ${STAGES[lead.stage].label}` };
  if (await isCustomer(ctx.db, lead.phone)) return { kind: 'cancel', reason: 'está na lista de compradores', won: true };
  if (run.touch === 'manual') return { kind: 'go' };

  if (s.sendMode === 'off') return { kind: 'cancel', reason: 'envios desligados' };
  if (lead.stage === 'conversa' || lead.stage === 'cibelly') return { kind: 'cancel', reason: `lead em ${STAGES[lead.stage].label}` };

  if (run.touch === '00') {
    if (resuming) return { kind: 'go' };
    if (lead.stage !== 'novo') return { kind: 'cancel', reason: 'lead já saiu de Novo' };
    const maxAgeMs = s.firstFlowMaxAgeMinutes * 60_000;
    if (!lead.first_inbound_at || now.getTime() - lead.first_inbound_at.getTime() > maxAgeMs) {
      return { kind: 'skip', reason: `lead escreveu há mais de ${s.firstFlowMaxAgeMinutes} min` };
    }
    const [manual] = await ctx.db`
      select 1 from messages where lead_id = ${lead.id} and direction = 'out' and wa_timestamp >= ${lead.first_inbound_at} limit 1`;
    if (manual) return { kind: 'skip', reason: 'já atendido à mão' };
    if (!inWindow(now, s)) return { kind: 'skip', reason: 'fora do horário de envio' };
  } else {
    const expected = lead.track && lead.track_step !== null ? touchAt(lead.track, lead.track_step)?.key : null;
    if (expected !== run.touch) return { kind: 'cancel', reason: 'lead mudou de etapa' };
    const today = localDate(now);
    if (run.touch_date < today) return { kind: 'cancel', reason: 'janela perdida' };
    if (!inWindow(now, s)) {
      const [sh, sm] = parseHHMM(s.windowStart);
      if (minuteOfDay(now) < sh * 60 + sm) return { kind: 'postpone', until: atLocal(today, s.windowStart), reason: 'antes do horário' };
      return { kind: 'cancel', reason: 'fora do horário de envio' };
    }
    if (!resuming && !gapOk(lead.last_outbound_at, now, s.minGapHours)) {
      const until = new Date(lead.last_outbound_at!.getTime() + s.minGapHours * 3_600_000);
      if (localDate(until) === today && inWindow(until, s)) return { kind: 'postpone', until, reason: `${s.minGapHours}h desde a última mensagem` };
      return { kind: 'cancel', reason: `menos de ${s.minGapHours}h desde a última mensagem` };
    }
  }

  if (resuming) return { kind: 'go' };
  const startOfDay = atLocal(localDate(now), '00:00');
  const [sentToday] = await ctx.db<{ count: number }[]>`
    select count(*)::int as count from flow_runs
    where instance_id = ${inst.id} and status = 'sent' and touch <> 'manual' and finished_at >= ${startOfDay}`;
  if ((sentToday?.count ?? 0) >= inst.daily_cap) {
    await raiseAlert(ctx.db, {
      kind: 'cap',
      severity: 'warn',
      title: `Chip ${inst.label} chegou ao limite de ${inst.daily_cap} fluxos hoje`,
      body: 'Os próximos toques esperam. Toque que passar do dia é pulado, como manda a regra.',
      instanceId: inst.id,
      dedupeKey: `cap:${inst.id}:${localDate(now)}`,
    });
    return { kind: 'postpone', until: new Date(now.getTime() + 30 * 60_000), reason: 'limite diário do chip' };
  }
  return { kind: 'go' };
}

async function finish(ctx: Ctx, s: Settings, run: RunRow, decision: Exclude<Decision, { kind: 'go' }>): Promise<Outcome> {
  const now = ctx.now();
  if (decision.kind === 'postpone') {
    await ctx.db`update flow_runs set status = 'scheduled', scheduled_for = ${decision.until}, last_error = ${decision.reason} where id = ${run.id}`;
    return 'postponed';
  }
  await ctx.db.begin(async (tx) => {
    const status = decision.kind === 'skip' ? 'skipped' : 'cancelled';
    await tx`update flow_runs set status = ${status}, skip_reason = ${decision.reason}, finished_at = now() where id = ${run.id}`;
    const lead = await getLead(tx, run.lead_id, true);
    if (!lead) return;
    const label = TOUCH_LABEL[run.touch] ?? run.touch;
    await addEvent(tx, lead.id, decision.kind === 'skip' ? 'touch_skipped' : 'touch_cancelled', SYSTEM, { detail: `${label}: ${decision.reason}` });
    if (decision.kind === 'skip') {
      await advanceAfterRun(tx, s, lead, run, now);
    } else if (decision.won) {
      await markWon(tx, lead, SYSTEM, 'está na lista de compradores');
    } else if (lead.track && lead.next_touch_at === null && !CLOSED_STAGES.includes(lead.stage) && lead.stage !== 'conversa' && lead.stage !== 'cibelly') {
      await tx`update leads set next_touch_at = ${now} where id = ${lead.id}`;
    }
  });
  return decision.kind === 'skip' ? 'skipped' : 'cancelled';
}

function stopped(lead: LeadRow | null): boolean {
  return !lead || CLOSED_STAGES.includes(lead.stage) || lead.stage === 'conversa' || lead.stage === 'cibelly';
}

async function deliverRun(ctx: Ctx, s: Settings, inst: InstanceRow, run: RunRow, stepDelay: boolean): Promise<Outcome> {
  const db = ctx.db;
  const lead = await getLead(db, run.lead_id);
  const loaded = await getFlow(db, run.flow_id);
  const decision = await guard(ctx, s, inst, run, lead, loaded?.flow ?? null, ctx.now());
  if (decision.kind !== 'go') return finish(ctx, s, run, decision);
  const { flow, steps } = loaded!;
  const expert = await getExpert(db, lead!.expert_id);
  const rendered = renderSteps(steps, await variablesFor(db, lead!, expert));

  if (rendered.missing.length) {
    const now = ctx.now();
    const reason = `faltam variáveis: ${rendered.missing.join(', ')}`;
    await db`update flow_runs set status = 'failed', last_error = ${reason}, finished_at = now() where id = ${run.id}`;
    await db`update leads set next_touch_at = ${new Date(now.getTime() + 60 * 60_000)} where id = ${lead!.id} and track is not null`;
    await raiseAlert(db, {
      kind: 'variables',
      severity: 'warn',
      title: `Fluxo ${flow.code} (${expert.name}) parado: ${reason}`,
      body: 'Preencha as variáveis da semana na tela Fluxos. Enquanto faltar, o fluxo não sai.',
      dedupeKey: `vars:${flow.id}:${localDate(now)}`,
    });
    return 'failed';
  }
  if (!rendered.steps.length) return finish(ctx, s, run, { kind: 'skip', reason: 'fluxo sem mensagens' });

  if (s.aiGate && run.touch !== 'manual' && run.touch !== '00') {
    const gate = await aiGate(ctx, lead!, expert, flow, rendered.steps).catch(() => null);
    if (gate && gate.decision !== 'enviar') {
      return finish(ctx, s, run, gate.decision === 'pular' ? { kind: 'skip', reason: `IA: ${gate.reason}` } : { kind: 'cancel', reason: `IA: ${gate.reason}` });
    }
  }

  const { instance } = await sendTarget(db, lead!);
  if (instance.id !== inst.id) {
    await db`update flow_runs set status = 'scheduled', instance_id = ${instance.id}, attempts = attempts - 1 where id = ${run.id}`;
    return 'postponed';
  }
  const origin = run.touch === 'manual' ? 'crm' : 'fluxo';
  for (let i = run.steps_sent; i < rendered.steps.length; i++) {
    const step = rendered.steps[i]!;
    if (i > run.steps_sent) {
      if (stepDelay && step.delaySeconds > 0) await pause(step.delaySeconds * 1000);
      if (stopping) {
        await db`update flow_runs set status = 'scheduled', scheduled_for = ${ctx.now()}, attempts = greatest(attempts - 1, 0) where id = ${run.id}`;
        return 'postponed';
      }
    }
    const fresh = await getLead(db, lead!.id);
    if (run.touch !== 'manual' && i > run.steps_sent && stopped(fresh)) {
      await db`update flow_runs set status = 'cancelled', skip_reason = 'lead respondeu no meio do fluxo', finished_at = now() where id = ${run.id}`;
      return 'cancelled';
    }
    if (step.kind === 'text') {
      await sendTextNow(ctx, fresh ?? lead!, step.text!, { origin, runId: run.id, userId: run.created_by });
    } else {
      const [audio] = await db<{ media_id: string; duration_seconds: string | null }[]>`
        select media_id, duration_seconds from library_audios where id = ${step.audioId}`;
      if (!audio) throw new Error('áudio do fluxo não encontrado');
      await sendAudioNow(ctx, fresh ?? lead!, { mediaId: audio.media_id, seconds: audio.duration_seconds ? Number(audio.duration_seconds) : null }, {
        origin,
        runId: run.id,
        userId: run.created_by,
      });
    }
    await db`update flow_runs set steps_sent = ${i + 1} where id = ${run.id}`;
  }

  await db.begin(async (tx) => {
    await tx`update flow_runs set status = 'sent', finished_at = now(), last_error = null where id = ${run.id}`;
    await tx`update leads set last_flow_at = now() where id = ${run.lead_id}`;
    const l = await getLead(tx, run.lead_id, true);
    if (!l) return;
    await addEvent(tx, l.id, 'flow_sent', SYSTEM, { detail: `Fluxo ${flow.code} · ${flow.name} (${TOUCH_LABEL[run.touch] ?? run.touch})` });
    await advanceAfterRun(tx, s, l, run, ctx.now());
  });
  return 'sent';
}
