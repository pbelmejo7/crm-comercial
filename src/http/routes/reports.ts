import { Hono } from 'hono';
import { z } from 'zod';
import { BOARDS, STAGES, STAGE_KEYS } from '../../domain/stages';
import { errMsg } from '../../log';
import { buildReport, saveReport, sendReportWhatsapp } from '../../services/reports';
import { loadSettings } from '../../services/settings';
import type { Ctx } from '../../services/types';
import { addDays, atLocal, localDate } from '../../time';
import { JOBS } from '../../services/jobs';
import { requireRole, type AppEnv } from '../auth';
import { HttpError, expertParam, readBody } from '../util';

export function reportRoutes(ctx: Ctx) {
  const r = new Hono<AppEnv>();
  const db = ctx.db;

  r.get('/meta', async (c) => {
    const experts = await db<{ id: string; name: string; sales_url: string }[]>`select id, name, sales_url from experts order by id`;
    const s = await loadSettings(db);
    const user = c.get('user');
    return c.json({
      user: { id: user.id, username: user.username, name: user.name, role: user.role, expertId: user.expert_id, mustChangePassword: user.must_change_password },
      experts: experts.map((e) => ({ id: e.id, name: e.name, salesUrl: e.sales_url })),
      boards: BOARDS,
      stages: Object.fromEntries(STAGE_KEYS.map((k) => [k, STAGES[k]])),
      sendMode: s.sendMode,
    });
  });

  r.get('/dashboard', async (c) => {
    const expert = expertParam(c);
    const now = ctx.now();
    const [today, week] = await Promise.all([
      buildReport(ctx, atLocal(localDate(now), '00:00'), now, expert),
      buildReport(ctx, atLocal(addDays(localDate(now), -6), '00:00'), now, expert),
    ]);
    const ef = expert === 'all' ? db`` : db`and l.expert_id = ${expert}`;
    const [pending] = await db<{ approvals: number; queued: number; failed: number; unread: number; waiting: number }[]>`
      select
        (select count(*)::int from flow_runs r join leads l on l.id = r.lead_id where r.status = 'awaiting_approval' ${ef}) as approvals,
        (select count(*)::int from flow_runs r join leads l on l.id = r.lead_id where r.status in ('scheduled', 'sending') ${ef}) as queued,
        (select count(*)::int from flow_runs r join leads l on l.id = r.lead_id where r.status = 'failed' and r.finished_at > now() - interval '1 day' ${ef}) as failed,
        (select count(*)::int from leads l where l.unread_count > 0 ${ef}) as unread,
        (select count(*)::int from leads l where l.last_message_dir = 'in' and l.stage in ('novo', 'atendimento', 'cibelly', 'conversa') ${ef}) as waiting`;
    const [alerts] = await db<{ open: number; critical: number }[]>`
      select count(*)::int as open, count(*) filter (where severity = 'critical')::int as critical from alerts where resolved_at is null`;
    const workers = await db<{ job: string; last_run_at: Date | null; last_ok_at: Date | null; last_error: string | null }[]>`
      select job, last_run_at, last_ok_at, last_error from worker_state`;
    const beat = workers.find((w) => w.job === 'events')?.last_run_at ?? null;
    const s = await loadSettings(db);
    return c.json({
      sendMode: s.sendMode,
      today,
      week,
      pending,
      alerts,
      worker: { lastBeat: beat, alive: !!beat && now.getTime() - beat.getTime() < 60_000 },
    });
  });

  r.get('/reports', async (c) => {
    const rows = await db<{ id: string; kind: string; period_start: Date; period_end: Date; body: string; created_at: Date; sent_at: Date | null }[]>`
      select id, kind, period_start, period_end, body, created_at, sent_at from reports order by created_at desc limit 60`;
    return c.json({
      reports: rows.map((x) => ({ id: x.id, kind: x.kind, from: x.period_start, to: x.period_end, body: x.body, createdAt: x.created_at, sentAt: x.sent_at })),
    });
  });

  r.post('/reports', requireRole('admin', 'dono'), async (c) => {
    const { days } = await readBody(c, z.object({ days: z.number().int().min(1).max(31) }));
    const now = ctx.now();
    const from = atLocal(addDays(localDate(now), -(days - 1)), '00:00');
    const rep = await saveReport(ctx, 'manual', from, now);
    return c.json(rep);
  });

  r.post('/reports/:id/send', requireRole('admin', 'dono'), async (c) => {
    try {
      return c.json({ sent: await sendReportWhatsapp(ctx, c.req.param('id')) });
    } catch (e) {
      throw new HttpError(409, errMsg(e));
    }
  });

  r.get('/stats', async (c) => {
    const expert = expertParam(c);
    const days = Math.min(90, Math.max(1, Number(c.req.query('days') ?? 7) || 7));
    const now = ctx.now();
    return c.json(await buildReport(ctx, atLocal(addDays(localDate(now), -(days - 1)), '00:00'), now, expert));
  });

  r.get('/agents', async (c) => {
    const rows = await db<{ job: string; last_run_at: Date | null; last_ok_at: Date | null; last_error: string | null; last_result: unknown }[]>`
      select job, last_run_at, last_ok_at, last_error, last_result from worker_state`;
    const [q] = await db<{ events: number; queued_msgs: number; transcripts: number; ai_today: number; ai_cost_today: string | null; ai_errors_today: number }[]>`
      select
        (select count(*)::int from wa_events where processed_at is null) as events,
        (select count(*)::int from messages where status = 'queued') as queued_msgs,
        (select count(*)::int from messages where transcript_status = 'pending') as transcripts,
        (select count(*)::int from ai_calls where created_at >= ${atLocal(localDate(ctx.now()), '00:00')}) as ai_today,
        (select sum(cost_usd) from ai_calls where created_at >= ${atLocal(localDate(ctx.now()), '00:00')}) as ai_cost_today,
        (select count(*)::int from ai_calls where not ok and created_at >= ${atLocal(localDate(ctx.now()), '00:00')}) as ai_errors_today`;
    return c.json({
      jobs: Object.entries(JOBS).map(([job, meta]) => {
        const w = rows.find((x) => x.job === job);
        return { job, ...meta, lastRunAt: w?.last_run_at ?? null, lastOkAt: w?.last_ok_at ?? null, lastError: w?.last_error ?? null, lastResult: w?.last_result ?? null };
      }),
      queues: {
        events: q?.events ?? 0,
        queuedMessages: q?.queued_msgs ?? 0,
        transcripts: q?.transcripts ?? 0,
        aiCallsToday: q?.ai_today ?? 0,
        aiCostToday: Math.round(Number(q?.ai_cost_today ?? 0) * 100) / 100,
        aiErrorsToday: q?.ai_errors_today ?? 0,
      },
    });
  });

  return r;
}
