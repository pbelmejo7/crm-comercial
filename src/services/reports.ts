import { BOARDS, STAGES, STAGE_KEYS, type Board } from '../domain/stages';
import { errMsg, log } from '../log';
import { addDays, atLocal, formatLocal, localDate, minuteOfDay, parseHHMM, weekdayOf } from '../time';
import { aiKey, chat } from './ai';
import { loadSettings, type Settings } from './settings';
import { sendTelegram, sendToTeam } from './notify';
import type { Ctx } from './types';

export interface FlowStats {
  code: string;
  name: string;
  sent: number;
  replied: number;
  optOut: number;
  won: number;
}

export interface ExpertStats {
  expertId: string;
  name: string;
  aiMode: string;
  newLeads: number;
  firstContacts: number;
  touches: Record<string, number>;
  touchesSkipped: number;
  replied: number;
  hot: number;
  cibelly: number;
  cibellyWon: number;
  won: number;
  conversionPct: number | null;
  optOut: number;
  alunos: number;
  waiting: number;
  stages: Record<string, number>;
  flows: FlowStats[];
}

export interface ReportData {
  from: string;
  to: string;
  sendMode: string;
  experts: ExpertStats[];
  chips: { id: string; label: string; status: string; sent: number; failed: number }[];
  alertsOpened: number;
  aiCalls: number;
  aiCostUsd: number;
}

const n = (v: unknown) => Number(v ?? 0);

async function flowStats(ctx: Ctx, expertId: string, from: Date, to: Date): Promise<FlowStats[]> {
  const db = ctx.db;
  const sent = await db<{ code: string; name: string; sent: number; replied: number; opt_out: number }[]>`
    select f.code, f.name, count(*)::int as sent,
      count(*) filter (where exists (
        select 1 from messages m where m.lead_id = r.lead_id and m.direction = 'in'
          and m.wa_timestamp > r.finished_at and m.wa_timestamp <= r.finished_at + interval '24 hours'))::int as replied,
      count(*) filter (where l.opted_out_at > r.finished_at and l.opted_out_at <= r.finished_at + interval '24 hours')::int as opt_out
    from flow_runs r join flows f on f.id = r.flow_id join leads l on l.id = r.lead_id
    where l.expert_id = ${expertId} and r.status = 'sent' and r.finished_at >= ${from} and r.finished_at < ${to}
    group by f.code, f.name`;
  const won = await db<{ code: string; name: string; won: number }[]>`
    select f.code, f.name, count(*)::int as won
    from leads l
    join lateral (
      select r.flow_id from flow_runs r
      where r.lead_id = l.id and r.status = 'sent' and r.finished_at <= l.won_at
      order by r.finished_at desc limit 1
    ) last on true
    join flows f on f.id = last.flow_id
    where l.expert_id = ${expertId} and l.won_at >= ${from} and l.won_at < ${to}
    group by f.code, f.name`;
  const byCode = new Map<string, FlowStats>();
  for (const r of sent) byCode.set(r.code, { code: r.code, name: r.name, sent: r.sent, replied: r.replied, optOut: r.opt_out, won: 0 });
  for (const w of won) {
    const cur = byCode.get(w.code) ?? { code: w.code, name: w.name, sent: 0, replied: 0, optOut: 0, won: 0 };
    cur.won = w.won;
    byCode.set(w.code, cur);
  }
  return [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code));
}

export async function buildReport(ctx: Ctx, from: Date, to: Date, expertFilter: string | 'all' = 'all'): Promise<ReportData> {
  const db = ctx.db;
  const s = await loadSettings(db);
  const experts = await db<{ id: string; name: string; ai_mode: string }[]>`
    select id, name, ai_mode from experts ${expertFilter === 'all' ? db`` : db`where id = ${expertFilter}`} order by id`;
  const out: ExpertStats[] = [];
  for (const e of experts) {
    const [row] = await db<Record<string, number>[]>`
      select
        (select count(*) from leads where expert_id = ${e.id} and source = 'whatsapp' and created_at >= ${from} and created_at < ${to}) as new_leads,
        (select count(distinct l.id) from leads l join messages m on m.lead_id = l.id
           where l.expert_id = ${e.id} and m.direction = 'in' and m.wa_timestamp >= ${from} and m.wa_timestamp < ${to}
             and l.created_at < ${from}) as replied,
        (select count(distinct ev.lead_id) from lead_events ev join leads l on l.id = ev.lead_id
           where l.expert_id = ${e.id} and ev.kind = 'hot' and ev.created_at >= ${from} and ev.created_at < ${to}) as hot,
        (select count(*) from leads where expert_id = ${e.id} and cibelly_at >= ${from} and cibelly_at < ${to}) as cibelly,
        (select count(*) from leads where expert_id = ${e.id} and won_at >= ${from} and won_at < ${to} and cibelly_at is not null) as cibelly_won,
        (select count(*) from leads where expert_id = ${e.id} and won_at >= ${from} and won_at < ${to}) as won,
        (select count(*) from leads where expert_id = ${e.id} and opted_out_at >= ${from} and opted_out_at < ${to}) as opt_out,
        (select count(*) from lead_events ev join leads l on l.id = ev.lead_id
           where l.expert_id = ${e.id} and ev.to_stage = 'aluno' and ev.created_at >= ${from} and ev.created_at < ${to}) as alunos,
        (select count(*) from leads where expert_id = ${e.id} and last_message_dir = 'in'
           and stage in ('novo', 'atendimento', 'cibelly', 'conversa')) as waiting,
        (select count(*) from flow_runs r join leads l on l.id = r.lead_id
           where l.expert_id = ${e.id} and r.status = 'skipped' and r.finished_at >= ${from} and r.finished_at < ${to}) as skipped`;
    const touches = await db<{ touch: string; c: number }[]>`
      select r.touch, count(*)::int as c from flow_runs r join leads l on l.id = r.lead_id
      where l.expert_id = ${e.id} and r.status = 'sent' and r.finished_at >= ${from} and r.finished_at < ${to}
      group by r.touch`;
    const stages = await db<{ stage: string; c: number }[]>`
      select stage, count(*)::int as c from leads where expert_id = ${e.id} group by stage`;
    const t = Object.fromEntries(touches.map((x) => [x.touch, x.c]));
    const newLeads = n(row?.new_leads);
    const won = n(row?.won);
    out.push({
      expertId: e.id,
      name: e.name,
      aiMode: e.ai_mode,
      newLeads,
      firstContacts: n(t['00']),
      touches: t,
      touchesSkipped: n(row?.skipped),
      replied: n(row?.replied),
      hot: n(row?.hot),
      cibelly: n(row?.cibelly),
      cibellyWon: n(row?.cibelly_won),
      won,
      conversionPct: newLeads ? Math.round((won / newLeads) * 1000) / 10 : null,
      optOut: n(row?.opt_out),
      alunos: n(row?.alunos),
      waiting: n(row?.waiting),
      stages: Object.fromEntries(STAGE_KEYS.map((k) => [k, stages.find((x) => x.stage === k)?.c ?? 0])),
      flows: await flowStats(ctx, e.id, from, to),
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
    sendMode: s.sendMode,
    experts: out,
    chips,
    alertsOpened: misc?.alerts ?? 0,
    aiCalls: misc?.ai_calls ?? 0,
    aiCostUsd: Math.round(Number(misc?.ai_cost ?? 0) * 100) / 100,
  };
}

const SEND_MODE_LABEL: Record<string, string> = { off: 'desligados', approval: 'com aprovação', live: 'automáticos' };
const AI_MODE_LABEL: Record<string, string> = { off: 'desligada', suggest: 'sugere respostas', auto: 'responde sozinha' };
const pct = (part: number, total: number) => (total ? ` (${String(Math.round((part / total) * 100))}%)` : '');
const decimal = (v: number) => v.toFixed(1).replace('.', ',');

/** Texto do relatório, formatado para WhatsApp (*negrito*, _itálico_). */
export function reportText(title: string, d: ReportData): string {
  const lines = [`📊 *${title}*`, `${formatLocal(new Date(d.from), 'dd/MM HH:mm')} → ${formatLocal(new Date(d.to), 'dd/MM HH:mm')}`];
  lines.push(`Envios ${SEND_MODE_LABEL[d.sendMode] ?? d.sendMode}`, '');
  for (const e of d.experts) {
    lines.push(`*${e.name}* · IA ${AI_MODE_LABEL[e.aiMode] ?? e.aiMode}`);
    lines.push(`Leads novos: ${e.newLeads} · 1º contato (00): ${e.firstContacts}`);
    lines.push(`Responderam: ${e.replied} · Quentes: ${e.hot} · Esperando resposta agora: ${e.waiting}`);
    lines.push(`Cibelly pegou: ${e.cibelly} · vendeu: ${e.cibellyWon}`);
    lines.push(`Vendas: ${e.won}${e.conversionPct !== null ? ` · ${decimal(e.conversionPct)}% dos leads novos` : ''}`);
    lines.push(`Saíram: ${e.optOut} · Aluno/suporte: ${e.alunos}${e.touchesSkipped ? ` · Toques pulados: ${e.touchesSkipped}` : ''}`);
    if (e.flows.length) {
      lines.push('', '_Fluxos: enviados · responderam em 24h · saíram · vendas_');
      for (const f of e.flows) lines.push(`${f.code} ${f.name}: ${f.sent} · ${f.replied}${pct(f.replied, f.sent)} · ${f.optOut} · ${f.won}`);
    }
    lines.push('', '_Funil agora_');
    for (const board of Object.keys(BOARDS) as Board[]) {
      const parts = STAGE_KEYS.filter((k) => STAGES[k].board === board && e.stages[k]).map((k) => `${STAGES[k].label} ${e.stages[k]}`);
      if (parts.length) lines.push(`${BOARDS[board]}: ${parts.join(' · ')}`);
    }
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
            'Você é o analista do time comercial. Leia os números do período e escreva até 4 frases curtas em português: o que foi bem, o que preocupa e uma ação prática para amanhã. Olhe a conversão, o funil e os fluxos que mais trazem resposta, saída e venda. Não invente números que não estão nos dados.',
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
  if (reading) body += `\n\n🧠 *Leitura do analista*\n${reading}`;
  const [row] = await ctx.db<{ id: string }[]>`
    insert into reports (kind, period_start, period_end, body, data) values (${kind}, ${from}, ${to}, ${body}, ${ctx.db.json(data as never)})
    returning id`;
  return { id: row!.id, body };
}

/** Manda um relatório já gerado para os números de relatório (botão "Mandar no WhatsApp"). */
export async function sendReportWhatsapp(ctx: Ctx, id: string): Promise<number> {
  const s = await loadSettings(ctx.db);
  if (!s.reportPhones.length) throw new Error('cadastre os números que recebem o relatório em Configurações');
  const [rep] = await ctx.db<{ body: string }[]>`select body from reports where id = ${id}`;
  if (!rep) throw new Error('relatório não encontrado');
  const sent = await sendToTeam(ctx, s.reportPhones, rep.body, s.reportInstanceId || null);
  await ctx.db`update reports set sent_at = now() where id = ${id}`;
  return sent;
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
    await deliver(ctx, s, r.id, r.body, !!s.dailyReportWhatsappUntil && today <= s.dailyReportWhatsappUntil);
    made.push('daily');
  }
  const [wh, wm] = parseHHMM(s.weeklyReportTime);
  if (weekdayOf(now) === s.weeklyReportWeekday && minuteOfDay(now) >= wh * 60 + wm && !(await alreadyMade(ctx, 'report_weekly', today))) {
    const r = await saveReport(ctx, 'weekly', atLocal(addDays(today, -7), '00:00'), now);
    await markMade(ctx, 'report_weekly', today);
    await deliver(ctx, s, r.id, r.body, true);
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

async function deliver(ctx: Ctx, s: Settings, id: string, body: string, whatsapp: boolean) {
  let ok = await sendTelegram(ctx, body).catch(() => false);
  if (whatsapp && s.reportPhones.length) {
    try {
      if (await sendToTeam(ctx, s.reportPhones, body, s.reportInstanceId || null)) ok = true;
    } catch (e) {
      log.warn('relatório por WhatsApp falhou', { error: errMsg(e) });
    }
  }
  if (ok) await ctx.db`update reports set sent_at = now() where id = ${id}`;
}
