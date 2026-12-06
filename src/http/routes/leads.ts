import { Hono } from 'hono';
import { z } from 'zod';
import { normalizePhoneInput, onlyDigits } from '../../domain/phone';
import { d0AnchorFor } from '../../domain/rules';
import { CLOSED_STAGES, STAGES, STAGE_KEYS, type Stage } from '../../domain/stages';
import { errMsg } from '../../log';
import { conversationText, suggestReply } from '../../services/ai';
import { EvolutionError } from '../../evolution/client';
import { flowByCode } from '../../services/flows';
import { addEvent } from '../../services/history';
import {
  createLead,
  getExpert,
  getLead,
  isCustomer,
  isTeamNumber,
  markObjection,
  markWon,
  moveToStep,
  optOut,
  release,
  setStage,
  takeCibelly,
  toAluno,
  toConversa,
  toPessoal,
} from '../../services/leads';
import { SendError, sendTextNow } from '../../services/outbound';
import { createRun } from '../../services/runs';
import { loadSettings } from '../../services/settings';
import type { Actor, Ctx, LeadRow, RunRow } from '../../services/types';
import type { AppEnv } from '../auth';
import { leadCard, leadDetail, runView } from '../dto';
import { HttpError, byExpert, expertParam, readBody } from '../util';

function actorOf(user: { id: string; name: string }): Actor {
  return { name: user.name, userId: user.id };
}

function sendErrorToHttp(e: unknown): never {
  if (e instanceof SendError) throw new HttpError(409, e.message);
  if (e instanceof EvolutionError) throw new HttpError(502, `WhatsApp recusou o envio (${e.status}): ${e.body.slice(0, 200)}`);
  throw e;
}

export function leadRoutes(ctx: Ctx) {
  const r = new Hono<AppEnv>();
  const db = ctx.db;

  r.get('/board', async (c) => {
    const expert = expertParam(c);
    const board = c.req.query('board') ?? 'entrada';
    const stages = STAGE_KEYS.filter((k) => STAGES[k].board === board);
    const counts = await db<{ stage: string; n: number }[]>`
      select stage, count(*)::int as n from leads where stage = any(${db.array(stages)}::text[]) ${byExpert(db, expert)} group by stage`;
    const columns = [];
    for (const stage of stages) {
      const rows = await db<LeadRow[]>`
        select * from leads where stage = ${stage} ${byExpert(db, expert)}
        order by coalesce(last_message_at, stage_changed_at) desc limit 60`;
      columns.push({ stage, label: STAGES[stage].label, count: counts.find((x) => x.stage === stage)?.n ?? 0, leads: rows.map(leadCard) });
    }
    return c.json({ columns });
  });

  r.get('/leads', async (c) => {
    const expert = expertParam(c);
    const stage = c.req.query('stage');
    const q = c.req.query('q')?.trim() ?? '';
    const page = Math.max(0, Number(c.req.query('page') ?? 0) || 0);
    const stageF = stage && (STAGE_KEYS as string[]).includes(stage) ? db`and stage = ${stage}` : db``;
    const digits = onlyDigits(q);
    const qF = q
      ? db`and (name ilike ${`%${q}%`} or push_name ilike ${`%${q}%`} ${digits.length >= 4 ? db`or phone like ${`%${digits}%`}` : db``})`
      : db``;
    const rows = await db<LeadRow[]>`
      select * from leads where true ${byExpert(db, expert)} ${stageF} ${qF}
      order by coalesce(last_message_at, created_at) desc limit 50 offset ${page * 50}`;
    const [count] = await db<{ total: number }[]>`
      select count(*)::int as total from leads where true ${byExpert(db, expert)} ${stageF} ${qF}`;
    return c.json({ leads: rows.map(leadCard), total: count?.total ?? 0 });
  });

  r.get('/conversations', async (c) => {
    const expert = expertParam(c);
    const filter = c.req.query('filter') ?? 'all';
    const q = c.req.query('q')?.trim() ?? '';
    const user = c.get('user');
    const f =
      filter === 'unread'
        ? db`and unread_count > 0`
        : filter === 'waiting'
          ? db`and last_message_dir = 'in' and stage <> all(${db.array([...CLOSED_STAGES])}::text[])`
          : filter === 'hot'
            ? db`and (stage in ('novo', 'atendimento') or (hot_at is not null and stage <> 'cibelly'))`
            : filter === 'mine'
              ? db`and assigned_to = ${user.id}`
              : db``;
    const digits = onlyDigits(q);
    const qF = q ? db`and (name ilike ${`%${q}%`} or push_name ilike ${`%${q}%`} ${digits.length >= 4 ? db`or phone like ${`%${digits}%`}` : db``})` : db``;
    const rows = await db<LeadRow[]>`
      select * from leads where last_message_at is not null ${byExpert(db, expert)} ${f} ${qF}
      order by last_message_at desc limit 150`;
    return c.json({ leads: rows.map(leadCard) });
  });

  r.get('/queue', async (c) => {
    const expert = expertParam(c);
    const hot = await db<LeadRow[]>`
      select * from leads
      where (stage in ('novo', 'atendimento') or (hot_at is not null and stage <> all(${db.array([...CLOSED_STAGES, 'cibelly'])}::text[])))
        ${byExpert(db, expert)}
      order by (hot_at is not null) desc, coalesce(hot_at, first_inbound_at, created_at) asc limit 200`;
    const cibelly = await db<LeadRow[]>`
      select * from leads where stage = 'cibelly' ${byExpert(db, expert)} order by coalesce(last_message_at, stage_changed_at) desc limit 200`;
    const waiting = await db<LeadRow[]>`
      select * from leads where last_message_dir = 'in' and stage in ('conversa', 'cibelly', 'novo', 'atendimento') ${byExpert(db, expert)}
      order by last_message_at asc limit 200`;
    return c.json({ hot: hot.map(leadCard), cibelly: cibelly.map(leadCard), waiting: waiting.map(leadCard) });
  });

  r.get('/leads/:id', async (c) => {
    const id = c.req.param('id');
    const [lead] = await db<(LeadRow & { instance_label: string | null; assigned_name: string | null })[]>`
      select l.*, i.label as instance_label, u.name as assigned_name
      from leads l left join instances i on i.id = l.instance_id left join users u on u.id = l.assigned_to
      where l.id = ${id}`;
    if (!lead) throw new HttpError(404, 'lead não encontrado');
    const events = await db<{ id: string; kind: string; from_stage: string | null; to_stage: string | null; detail: string | null; actor: string; created_at: Date }[]>`
      select id, kind, from_stage, to_stage, detail, actor, created_at from lead_events where lead_id = ${id} order by created_at desc, id desc limit 150`;
    const runs = await db<(RunRow & { flow_code: string; flow_name: string })[]>`
      select r.*, f.code as flow_code, f.name as flow_name from flow_runs r join flows f on f.id = r.flow_id
      where r.lead_id = ${id} order by r.created_at desc limit 50`;
    const suggestions = await db<{ id: string; text: string; created_at: Date; for_message_id: string | null }[]>`
      select id, text, created_at, for_message_id from ai_suggestions where lead_id = ${id} and status = 'pending' order by created_at desc limit 3`;
    return c.json({
      lead: leadDetail(lead),
      events: events.map((e) => ({ id: e.id, kind: e.kind, from: e.from_stage, to: e.to_stage, detail: e.detail, actor: e.actor, at: e.created_at })),
      runs: runs.map(runView),
      suggestions: suggestions.map((s) => ({ id: s.id, text: s.text, createdAt: s.created_at, forMessageId: s.for_message_id })),
    });
  });

  r.get('/leads/:id/messages', async (c) => {
    const id = c.req.param('id');
    const before = c.req.query('before');
    const beforeF = before && !Number.isNaN(Date.parse(before)) ? db`and m.wa_timestamp < ${new Date(before)}` : db``;
    const rows = await db<
      {
        id: string;
        direction: string;
        origin: string;
        type: string;
        body: string | null;
        transcript: string | null;
        transcript_status: string | null;
        media_id: string | null;
        media_mime: string | null;
        status: string;
        error: string | null;
        wa_timestamp: Date;
        sent_by_name: string | null;
        run_id: string | null;
      }[]
    >`
      select m.id, m.direction, m.origin, m.type, m.body, m.transcript, m.transcript_status, m.media_id, m.media_mime,
             m.status, m.error, m.wa_timestamp, u.name as sent_by_name, m.run_id
      from messages m left join users u on u.id = m.sent_by
      where m.lead_id = ${id} ${beforeF}
      order by m.wa_timestamp desc, m.created_at desc limit 100`;
    return c.json({
      messages: rows.reverse().map((m) => ({
        id: m.id,
        direction: m.direction,
        origin: m.origin,
        type: m.type,
        body: m.body,
        transcript: m.transcript,
        transcriptStatus: m.transcript_status,
        mediaId: m.media_id,
        mediaMime: m.media_mime,
        status: m.status,
        error: m.error,
        at: m.wa_timestamp,
        sentByName: m.sent_by_name,
        runId: m.run_id,
      })),
    });
  });

  r.post('/leads/:id/messages', async (c) => {
    const { text } = await readBody(c, z.object({ text: z.string().trim().min(1).max(4000) }));
    const lead = await getLead(db, c.req.param('id'));
    if (!lead) throw new HttpError(404, 'lead não encontrado');
    if (lead.stage === 'fora') throw new HttpError(409, 'este lead pediu para sair: o CRM não envia mais mensagens para ele');
    await sendTextNow(ctx, lead, text, { origin: 'crm', userId: c.get('user').id }).catch(sendErrorToHttp);
    return c.json({ ok: true });
  });

  r.post('/leads/:id/read', async (c) => {
    await db`update leads set unread_count = 0 where id = ${c.req.param('id')}`;
    return c.json({ ok: true });
  });

  r.patch('/leads/:id', async (c) => {
    const body = await readBody(
      c,
      z.object({
        name: z.string().trim().max(120).nullable().optional(),
        profile: z.enum(['nunca_vendeu', 'ja_vende']).nullable().optional(),
        estagio: z.enum(['E1', 'E2', 'E3', 'E4']).nullable().optional(),
        notes: z.string().max(5000).nullable().optional(),
      }),
    );
    const fields = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
    if (!Object.keys(fields).length) throw new HttpError(422, 'nada para alterar');
    const [lead] = await db<LeadRow[]>`update leads set ${db({ ...fields, updated_at: new Date() } as never)} where id = ${c.req.param('id')} returning *`;
    if (!lead) throw new HttpError(404, 'lead não encontrado');
    await addEvent(db, lead.id, 'edit', actorOf(c.get('user')), { detail: `editou ${Object.keys(fields).join(', ')}` });
    return c.json({ lead: leadCard(lead) });
  });

  const Action = z.object({
    action: z.enum(['comprou', 'parar', 'objecao', 'pegar', 'soltar', 'aluno', 'pessoal', 'conversa', 'base', 'cadencia', 'enviar_fluxo', 'pausar_ia', 'retomar_ia']),
    flowCode: z.string().regex(/^\d{2}$/).optional(),
  });

  r.post('/leads/:id/action', async (c) => {
    const body = await readBody(c, Action);
    const user = c.get('user');
    const actor = actorOf(user);
    const s = await loadSettings(db);
    const now = ctx.now();
    const result = await db.begin(async (tx) => {
      const lead = await getLead(tx, c.req.param('id'), true);
      if (!lead) throw new HttpError(404, 'lead não encontrado');
      const owner = user.role === 'admin' || user.role === 'dono';
      if (lead.stage === 'fora' && body.action !== 'enviar_fluxo' && !owner) {
        throw new HttpError(403, 'só o dono pode tirar um lead do opt-out');
      }
      switch (body.action) {
        case 'comprou':
          return markWon(tx, lead, actor, `marcado como comprador por ${user.name}`);
        case 'parar':
          return optOut(tx, s, lead, actor, `pediu para parar (marcado por ${user.name})`, true);
        case 'objecao':
          if (CLOSED_STAGES.includes(lead.stage)) throw new HttpError(409, 'lead fora do comercial');
          return markObjection(tx, s, lead, now, actor);
        case 'pegar':
          return takeCibelly(tx, lead, actor);
        case 'soltar':
          return release(tx, s, lead, now, actor);
        case 'aluno':
          return toAluno(tx, lead, actor, `marcado como aluno/suporte por ${user.name}`);
        case 'pessoal':
          return toPessoal(tx, lead, actor, `marcado como contato pessoal por ${user.name}`);
        case 'pausar_ia':
        case 'retomar_ia': {
          const paused = body.action === 'pausar_ia';
          const [l] = await tx<LeadRow[]>`update leads set ai_paused = ${paused}, updated_at = now() where id = ${lead.id} returning *`;
          await addEvent(tx, lead.id, 'note', actor, { detail: paused ? `IA pausada neste lead por ${user.name}` : `IA retomada neste lead por ${user.name}` });
          return l!;
        }
        case 'conversa':
          return toConversa(tx, lead, actor, `marcado em conversa por ${user.name}`);
        case 'base':
          return setStage(tx, lead, 'encerrado', { track: null, track_anchor: null, track_step: null, next_touch_at: null, closed_at: now }, actor, `enviado para a base por ${user.name}`);
        case 'cadencia':
          return moveToStep(tx, s, { ...lead, estagio: lead.estagio }, 'cadencia', d0AnchorFor(now), 0, now, actor);
        case 'enviar_fluxo': {
          if (!body.flowCode) throw new HttpError(422, 'informe o fluxo');
          if (lead.stage === 'fora') throw new HttpError(409, 'este lead pediu para sair');
          if (await isCustomer(tx, lead.phone)) throw new HttpError(409, 'este número está na lista de compradores');
          const flow = await flowByCode(tx, lead.expert_id, body.flowCode);
          if (!flow || !flow.active) throw new HttpError(404, 'fluxo não encontrado ou desativado');
          const { run, existing } = await createRun(tx, s, lead, flow, 'manual', now, { manual: true, userId: user.id });
          if (!run) throw new HttpError(409, existing?.status === 'sent' ? 'esse fluxo já foi enviado para este lead' : `esse fluxo já está ${existing?.status ?? 'na fila'}`);
          await addEvent(tx, lead.id, 'flow_manual', actor, { detail: `pediu o envio do fluxo ${flow.code} · ${flow.name}` });
          return lead;
        }
      }
    });
    return c.json({ lead: leadCard(result as LeadRow) });
  });

  r.post('/leads', async (c) => {
    const body = await readBody(c, z.object({ expertId: z.string(), phone: z.string(), name: z.string().trim().max(120).optional() }));
    const phone = normalizePhoneInput(body.phone);
    if (!phone) throw new HttpError(422, 'telefone inválido');
    await getExpert(db, body.expertId).catch(() => {
      throw new HttpError(422, 'expert inválido');
    });
    if (await isTeamNumber(db, phone)) throw new HttpError(409, 'esse número é da equipe');
    if (await isCustomer(db, phone)) throw new HttpError(409, 'esse número está na lista de compradores');
    const s = await loadSettings(db);
    const actor = actorOf(c.get('user'));
    const now = ctx.now();
    const lead = await db.begin(async (tx) => {
      const { lead, created } = await createLead(
        tx,
        { expertId: body.expertId, instanceId: null, phone, lid: null, name: body.name || null, source: 'manual', stage: 'd0' },
        actor,
        'cadastrado à mão',
      );
      if (!created) throw new HttpError(409, 'esse número já é lead deste expert');
      return moveToStep(tx, s, lead, 'cadencia', d0AnchorFor(now), 0, now, actor);
    });
    return c.json({ lead: leadCard(lead as LeadRow) });
  });

  r.post('/leads/import', async (c) => {
    const body = await readBody(c, z.object({ expertId: z.string(), text: z.string().max(400_000) }));
    await getExpert(db, body.expertId).catch(() => {
      throw new HttpError(422, 'expert inválido');
    });
    const lines = body.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length > 2000) throw new HttpError(422, 'no máximo 2.000 linhas por vez');
    const actor = actorOf(c.get('user'));
    let created = 0;
    let existing = 0;
    let ignored = 0;
    const errors: string[] = [];
    for (const line of lines) {
      const [rawPhone, ...rest] = line.split(/[;,\t]/);
      const phone = normalizePhoneInput(rawPhone ?? '');
      if (!phone) {
        if (errors.length < 20) errors.push(`telefone inválido: ${line.slice(0, 40)}`);
        continue;
      }
      if ((await isTeamNumber(db, phone)) || (await isCustomer(db, phone))) {
        ignored++;
        continue;
      }
      const r = await db.begin((tx) =>
        createLead(
          tx,
          { expertId: body.expertId, instanceId: null, phone, lid: null, name: rest.join(' ').trim() || null, source: 'import', stage: 'encerrado', closedAt: ctx.now() },
          actor,
          'importado para a base de reativação',
        ),
      );
      if (r.created) created++;
      else existing++;
    }
    return c.json({ created, existing, ignored, errors });
  });

  r.post('/leads/:id/suggest', async (c) => {
    const lead = await getLead(db, c.req.param('id'));
    if (!lead) throw new HttpError(404, 'lead não encontrado');
    const s = await loadSettings(db);
    const expert = await getExpert(db, lead.expert_id);
    try {
      const text = await suggestReply(ctx, s, lead, expert, await conversationText(ctx, lead.id));
      const [row] = await db<{ id: string; created_at: Date }[]>`
        insert into ai_suggestions (lead_id, text, status, model) values (${lead.id}, ${text}, 'pending', ${s.aiModelReply}) returning id, created_at`;
      return c.json({ suggestion: { id: row!.id, text, createdAt: row!.created_at } });
    } catch (e) {
      throw new HttpError(502, `IA indisponível: ${errMsg(e)}`);
    }
  });

  r.post('/suggestions/:id/send', async (c) => {
    const { text } = await readBody(c, z.object({ text: z.string().trim().min(1).max(4000) }));
    const [sug] = await db<{ id: string; lead_id: string; status: string }[]>`select id, lead_id, status from ai_suggestions where id = ${c.req.param('id')}`;
    if (!sug || sug.status !== 'pending') throw new HttpError(409, 'sugestão já usada ou descartada');
    const lead = await getLead(db, sug.lead_id);
    if (!lead) throw new HttpError(404, 'lead não encontrado');
    if (lead.stage === 'fora') throw new HttpError(409, 'este lead pediu para sair');
    await sendTextNow(ctx, lead, text, { origin: 'crm', userId: c.get('user').id }).catch(sendErrorToHttp);
    await db`update ai_suggestions set status = 'sent', decided_by = ${c.get('user').id}, decided_at = now() where id = ${sug.id}`;
    return c.json({ ok: true });
  });

  r.post('/suggestions/:id/discard', async (c) => {
    await db`update ai_suggestions set status = 'discarded', decided_by = ${c.get('user').id}, decided_at = now() where id = ${c.req.param('id')} and status = 'pending'`;
    return c.json({ ok: true });
  });

  return r;
}

export type { Stage };
