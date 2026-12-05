import { STAGES, STAGE_KEYS } from '../domain/stages';
import { errMsg, log } from '../log';
import { addDays, atLocal, formatLocal, localDate, minuteOfDay, parseHHMM, weekdayOf } from '../time';
import { aiKey, chat } from './ai';
import { loadSettings, type Settings } from './settings';
import { sendTelegram } from './notify';
import type { Ctx } from './types';

export interface ExpertStats {
  expertId: string;
  name: string;
  newLeads: number;
  firstContacts: number;
  touches: Record<string, number>;
  touchesSkipped: number;
  replied: number;
  cibelly: number;
  won: number;
  optOut: number;
  alunos: number;
  stages: Record<string, number>;
}

export interface ReportData {
  from: string;
  to: string;
  experts: ExpertStats[];
  chips: { id: string; label: string; status: string; sent: number; failed: number }[];
  alertsOpened: number;
  aiCalls: number;
  aiCostUsd: number;
}

const n = (v: unknown) => Number(v ?? 0);

export async function buildReport(ctx: Ctx, from: Date, to: Date, expertFilter: string | 'all' = 'all'): Promise<ReportData> {
  const db = ctx.db;
  const experts = await db<{ id: string; name: string }[]>`
    select id, name from experts ${expertFilter === 'all' ? db`` : db`where id = ${expertFilter}`} order by id`;
  const out: ExpertStats[] = [];
  for (const e of experts) {
    const [row] = await db<Record<string, number>[]>`
      select
        (select count(*) from leads where expert_id = ${e.id} and source = 'whatsapp' and created_at >= ${from} and created_at < ${to}) as new_leads,
        (select count(distinct l.id) from leads l join messages m on m.lead_id = l.id
           where l.expert_id = ${e.id} and m.direction = 'in' and m.wa_timestamp >= ${from} and m.wa_timestamp < ${to}
             and l.created_at < ${from}) as replied,
        (select count(*) from leads where expert_id = ${e.id} and cibelly_at >= ${from} and cibelly_at < ${to}) as cibelly,
        (select count(*) from leads where expert_id = ${e.id} and won_at >= ${from} and won_at < ${to}) as won,
        (select count(*) from leads where expert_id = ${e.id} and opted_out_at >= ${from} and opted_out_at < ${to}) as opt_out,
        (select count(*) from lead_events ev join leads l on l.id = ev.lead_id
           where l.expert_id = ${e.id} and ev.to_stage = 'aluno' and ev.created_at >= ${from} and ev.created_at < ${to}) as alunos,
        (select count(*) from flow_runs r join leads l on l.id = r.lead_id
           where l.expert_id = ${e.id} and r.status = 'skipped' and r.finished_at >= ${from} and r.finished_at < ${to}) as skipped`;
    const touches = await db<{ touch: string; c: number }[]>`
      select r.touch, count(*)::int as c from flow_runs r join leads l on l.id = r.lead_id
      where l.expert_id = ${e.id} and r.status = 'sent' and r.finished_at >= ${from} and r.finished_at < ${to}
      group by r.touch`;
    const stages = await db<{ stage: string; c: number }[]>`
      select stage, count(*)::int as c from leads where expert_id = ${e.id} group by stage`;
    const t = Object.fromEntries(touches.map((x) => [x.touch, x.c]));
    out.push({
      expertId: e.id,
      name: e.name,
      newLeads: n(row?.new_leads),
      firstContacts: n(t['00']),
      touches: t,
      touchesSkipped: n(row?.skipped),
      replied: n(row?.replied),
      cibelly: n(row?.cibelly),
      won: n(row?.won),
      optOut: n(row?.opt_out),
      alunos: n(row?.alunos),
      stages: Object.fromEntries(STAGE_KEYS.map((k) => [k, stages.find((s) => s.stage === k)?.c ?? 0])),
    });
  }
  const chips = await db<{ id: string; label: string; status: string; sent: number; failed: number }[]>`
    select i.id, i.label, i.status,
      (select count(*)::int from flow_runs r where r.instance_id = i.id and r.status = 'sent' and r.finished_at >= ${from} and r.finished_at < ${to}) as sent,
      (select count(*)::int from flow_runs r where r.instance_id = i.id and r.status = 'failed' and r.finished_at >= ${from} and r.finished_at < ${to}) as failed
    from instances i ${expertFilter === 'all' ? db`` : db`where i.expert_id = ${expertFilter}`} order by i.expert_id, i.id`;
  const [misc] = await db<{ alerts: number; ai_calls: number; ai_cost: string | null }[]>`
    select
      (select count(*)::int from alerts where created_at >= ${from} and created_at < ${to}) as alerts,
      (select count(*)::int from ai_calls where created_at >= ${from} and created_at < ${to}) as ai_calls,
      (select sum(cost_usd) from ai_calls where created_at >= ${from} and created_at < ${to}) as ai_cost`;
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    experts: out,
    chips,
    alertsOpened: misc?.alerts ?? 0,
    aiCalls: misc?.ai_calls ?? 0,
    aiCostUsd: Math.round(Number(misc?.ai_cost ?? 0) * 100) / 100,
  };
}

const TOUCH_ORDER = ['d0', 'd1', 'd2', 'd3', 'd5', 'd7', 'r1', 'r2', 'r3', 'r_fim', 'n1', 'manual'];

export function reportText(title: string, d: ReportData): string {
  const lines = [`📊 ${title}`, `${formatLocal(new Date(d.from), 'dd/MM HH:mm')} → ${formatLocal(new Date(d.to), 'dd/MM HH:mm')}`, ''];
  for (const e of d.experts) {
    lines.push(`*${e.name}*`);
    lines.push(`Leads novos: ${e.newLeads} · 1º contato: ${e.firstContacts} · Cibelly pegou: ${e.cibelly}`);
    lines.push(`Responderam: ${e.replied} · Vendas: ${e.won} · Saíram: ${e.optOut} · Aluno/suporte: ${e.alunos}`);
    const t = TOUCH_ORDER.filter((k) => e.touches[k]).map((k) => `${k.toUpperCase()} ${e.touches[k]}`);
    if (t.length) lines.push(`Toques enviados: ${t.join(' · ')}`);
    if (e.touchesSkipped) lines.push(`Toques pulados: ${e.touchesSkipped}`);
    const open = ['novo', 'atendimento', 'cibelly', 'conversa'].map((k) => `${STAGES[k as keyof typeof STAGES].label}: ${e.stages[k] ?? 0}`);
    lines.push(`Agora: ${open.join(' · ')}`);
    lines.push('');
  }
  if (d.chips.length) {
    lines.push('*Chips*');
    for (const c of d.chips) lines.push(`${c.label}: ${c.status === 'open' ? 'conectado' : 'DESCONECTADO'} · ${c.sent} fluxos${c.failed ? ` · ${c.failed} falhas` : ''}`);
    lines.push('');
  }
  lines.push(`Alertas no período: ${d.alertsOpened} · IA: ${d.aiCalls} chamadas (US$ ${d.aiCostUsd.toFixed(2)})`);
  return lines.join('\n');
}

async function aiReading(ctx: Ctx, s: Settings, data: ReportData): Promise<string | null> {
  if (!(await aiKey(ctx))) return null;
  try {
    return await chat(ctx, {
      expertId: null,
      purpose: 'analista',
      model: s.aiModelReply,
      maxTokens: 400,
      messages: [
        {
          role: 'system',
          content:
            'Você é o analista do time comercial. Leia os números do período e escreva até 4 frases curtas em português: o que foi bem, o que preocupa e uma ação prática para amanhã. Não invente números que não estão nos dados.',
        },
        { role: 'user', content: JSON.stringify(data) },
      ],
    });
  } catch (e) {
    log.warn('analista falhou', { error: errMsg(e) });
    return null;
  }
}

export async function saveReport(ctx: Ctx, kind: 'daily' | 'weekly' | 'manual', from: Date, to: Date): Promise<{ id: string; body: string }> {
  const s = await loadSettings(ctx.db);
  const data = await buildReport(ctx, from, to);
  const title = kind === 'weekly' ? 'Relatório da semana' : kind === 'daily' ? `Relatório do dia ${formatLocal(to, 'dd/MM')}` : 'Relatório';
  let body = reportText(title, data);
  const reading = await aiReading(ctx, s, data);
  if (reading) body += `\n\n🧠 Leitura do analista\n${reading}`;
  const [row] = await ctx.db<{ id: string }[]>`
    insert into reports (kind, period_start, period_end, body, data) values (${kind}, ${from}, ${to}, ${body}, ${ctx.db.json(data as never)})
    returning id`;
  return { id: row!.id, body };
}

/** Relatório diário e semanal, cada um uma vez no horário configurado. */
export async function reportsTick(ctx: Ctx): Promise<{ made: string[] }> {
  const s = await loadSettings(ctx.db);
  const now = ctx.now();
  const today = localDate(now);
  const made: string[] = [];
  const [dh, dm] = parseHHMM(s.dailyReportTime);
  if (minuteOfDay(now) >= dh * 60 + dm && !(await alreadyMade(ctx, 'report_daily', today))) {
    const r = await saveReport(ctx, 'daily', atLocal(today, '00:00'), now);
    await markMade(ctx, 'report_daily', today);
    await deliver(ctx, r.id, r.body);
    made.push('daily');
  }
  const [wh, wm] = parseHHMM(s.weeklyReportTime);
  if (weekdayOf(now) === s.weeklyReportWeekday && minuteOfDay(now) >= wh * 60 + wm && !(await alreadyMade(ctx, 'report_weekly', today))) {
    const r = await saveReport(ctx, 'weekly', atLocal(addDays(today, -7), '00:00'), now);
    await markMade(ctx, 'report_weekly', today);
    await deliver(ctx, r.id, r.body);
    made.push('weekly');
  }
  return { made };
}

async function alreadyMade(ctx: Ctx, job: string, date: string): Promise<boolean> {
  const [st] = await ctx.db<{ last_result: { date?: string } | null }[]>`select last_result from worker_state where job = ${job}`;
  return st?.last_result?.date === date;
}

async function markMade(ctx: Ctx, job: string, date: string) {
  await ctx.db`
    insert into worker_state (job, last_run_at, last_ok_at, last_result) values (${job}, now(), now(), ${ctx.db.json({ date } as never)})
    on conflict (job) do update set last_run_at = now(), last_ok_at = now(), last_result = excluded.last_result`;
}

async function deliver(ctx: Ctx, id: string, body: string) {
  const ok = await sendTelegram(ctx, body).catch(() => false);
  if (ok) await ctx.db`update reports set sent_at = now() where id = ${id}`;
}
