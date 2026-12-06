import { Hono } from 'hono';
import { z } from 'zod';
import type { Config } from '../../config';
import { generatePassword, hashPassword } from '../../crypto';
import { brVariants, formatPhone, normalizePhoneInput, phoneFromJid } from '../../domain/phone';
import { CLOSED_STAGES } from '../../domain/stages';
import { EvolutionError } from '../../evolution/client';
import { errMsg, log } from '../../log';
import { aiKey, baseRules, defaultKnowledge } from '../../services/ai';
import { resolveAlerts } from '../../services/history';
import { getExpert, toAluno } from '../../services/leads';
import { createBatch, reactivationCandidates, SEGMENTS } from '../../services/scheduler';
import { SECRET_NAMES, secretHints, setSecret, type SecretName } from '../../services/secrets';
import { loadSettings, saveSettings, SettingsSchema } from '../../services/settings';
import type { Ctx, ExpertRow, InstanceRow, LeadRow } from '../../services/types';
import { atLocal, localDate } from '../../time';
import { requireRole, type AppEnv } from '../auth';
import { HttpError, expertParam, readBody } from '../util';

const owners = requireRole('admin', 'dono');
const adminOnly = requireRole('admin');

export function webhookUrl(config: Config): string {
  return `${config.CRM_INTERNAL_URL.replace(/\/$/, '')}/webhooks/evolution/${config.WEBHOOK_SECRET}`;
}

function evoError(e: unknown): never {
  if (e instanceof EvolutionError) throw new HttpError(502, `Evolution respondeu ${e.status}: ${e.body.slice(0, 300)}`);
  throw new HttpError(502, `Evolution indisponível: ${errMsg(e)}`);
}

function instanceView(i: InstanceRow & { sent_today?: number }) {
  return {
    id: i.id,
    expertId: i.expert_id,
    label: i.label,
    phone: i.phone,
    phoneLabel: formatPhone(i.phone),
    status: i.status,
    statusReason: i.status_reason,
    statusChangedAt: i.status_changed_at,
    qr: i.status === 'open' ? null : i.qr_code,
    pairingCode: i.status === 'open' ? null : i.pairing_code,
    qrUpdatedAt: i.qr_updated_at,
    sendingEnabled: i.sending_enabled,
    dailyCap: i.daily_cap,
    minGapSeconds: i.min_gap_seconds,
    lastSendAt: i.last_send_at,
    sentToday: i.sent_today ?? 0,
  };
}

export function adminRoutes(ctx: Ctx) {
  const r = new Hono<AppEnv>();
  const db = ctx.db;

  // ---------- chips (instâncias da Evolution) ----------

  r.get('/instances', async (c) => {
    const start = atLocal(localDate(ctx.now()), '00:00');
    const rows = await db<(InstanceRow & { sent_today: number })[]>`
      select i.*, (select count(*)::int from flow_runs r where r.instance_id = i.id and r.status = 'sent' and r.touch <> 'manual' and r.finished_at >= ${start}) as sent_today
      from instances i order by i.expert_id, i.created_at`;
    return c.json({ instances: rows.map(instanceView) });
  });

  r.post('/instances', owners, async (c) => {
    const body = await readBody(
      c,
      z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{2,30}$/, 'use letras minúsculas, números e hífen'), expertId: z.string(), label: z.string().trim().min(2).max(60) }),
    );
    await getExpert(db, body.expertId).catch(() => {
      throw new HttpError(422, 'expert inválido');
    });
    const [exists] = await db`select 1 from instances where id = ${body.id}`;
    if (exists) throw new HttpError(409, 'já existe um chip com esse identificador');
    const created = await ctx.evo.createInstance(body.id, webhookUrl(ctx.config)).catch(evoError);
    const [row] = await db<InstanceRow[]>`
      insert into instances (id, expert_id, label, status, qr_code, pairing_code, qr_updated_at)
      values (${body.id}, ${body.expertId}, ${body.label}, 'connecting', ${created.qr}, ${created.pairingCode}, now())
      returning *`;
    return c.json({ instance: instanceView(row!) });
  });

  r.post('/instances/:id/connect', owners, async (c) => {
    const id = c.req.param('id');
    const body = await readBody(c, z.object({ number: z.string().optional() })).catch(() => ({ number: undefined }));
    const [inst] = await db<InstanceRow[]>`select * from instances where id = ${id}`;
    if (!inst) throw new HttpError(404, 'chip não encontrado');
    const number = body.number ? normalizePhoneInput(body.number) : null;
    await ctx.evo.setWebhook(id, webhookUrl(ctx.config)).catch(evoError);
    const res = await ctx.evo.connect(id, number ?? undefined).catch(evoError);
    const [row] = await db<InstanceRow[]>`
      update instances set qr_code = coalesce(${res.qr}, qr_code), pairing_code = ${res.pairingCode}, qr_updated_at = now(),
             status = case when status = 'open' then status else 'connecting' end
      where id = ${id} returning *`;
    return c.json({ instance: instanceView(row!) });
  });

  r.post('/instances/:id/refresh', async (c) => {
    const id = c.req.param('id');
    const state = await ctx.evo.connectionState(id).catch(evoError);
    const all = await ctx.evo.fetchInstances().catch(() => []);
    const info = all.find((i) => i.name === id);
    const status = state === 'open' ? 'open' : state === 'connecting' ? 'connecting' : 'close';
    const phone = phoneFromJid(info?.ownerJid ?? null);
    const [row] = await db<InstanceRow[]>`
      update instances set status = ${status}, phone = coalesce(${phone}, phone),
             status_changed_at = case when status <> ${status} then now() else status_changed_at end
      where id = ${id} returning *`;
    if (!row) throw new HttpError(404, 'chip não encontrado');
    if (status === 'open') await resolveAlerts(db, `chip:${id}`);
    return c.json({ instance: instanceView(row) });
  });

  r.post('/instances/:id/logout', owners, async (c) => {
    const id = c.req.param('id');
    await ctx.evo.logout(id).catch((e) => {
      if (!(e instanceof EvolutionError && (e.status === 400 || e.status === 404))) evoError(e);
    });
    const [row] = await db<InstanceRow[]>`
      update instances set status = 'close', status_reason = 'desconectado pelo CRM', status_changed_at = now(), qr_code = null, pairing_code = null, sending_enabled = false
      where id = ${id} returning *`;
    if (!row) throw new HttpError(404, 'chip não encontrado');
    return c.json({ instance: instanceView(row) });
  });

  r.patch('/instances/:id', owners, async (c) => {
    const body = await readBody(
      c,
      z.object({
        label: z.string().trim().min(2).max(60).optional(),
        sendingEnabled: z.boolean().optional(),
        dailyCap: z.number().int().min(0).max(2000).optional(),
        minGapSeconds: z.number().min(0).max(3600).optional(),
      }),
    );
    const fields: Record<string, unknown> = {};
    if (body.label !== undefined) fields.label = body.label;
    if (body.sendingEnabled !== undefined) fields.sending_enabled = body.sendingEnabled;
    if (body.dailyCap !== undefined) fields.daily_cap = body.dailyCap;
    if (body.minGapSeconds !== undefined) fields.min_gap_seconds = body.minGapSeconds;
    if (!Object.keys(fields).length) throw new HttpError(422, 'nada para alterar');
    const [row] = await db<InstanceRow[]>`update instances set ${db(fields as never)} where id = ${c.req.param('id')} returning *`;
    if (!row) throw new HttpError(404, 'chip não encontrado');
    if (body.sendingEnabled !== undefined) log.info('envio do chip alterado', { instance: row.id, enabled: row.sending_enabled, by: c.get('user').username });
    return c.json({ instance: instanceView(row) });
  });

  r.delete('/instances/:id', owners, async (c) => {
    const id = c.req.param('id');
    const [used] = await db`select 1 from leads where instance_id = ${id} limit 1`;
    if (used) throw new HttpError(409, 'esse chip já tem conversas: desconecte em vez de apagar');
    await ctx.evo.deleteInstance(id).catch(() => {});
    await db`delete from flow_runs where instance_id = ${id} and status in ('scheduled', 'awaiting_approval', 'cancelled', 'skipped')`;
    await db`delete from instances where id = ${id}`;
    return c.json({ ok: true });
  });

  // ---------- configurações ----------

  r.get('/settings', async (c) => {
    const settings = await loadSettings(db);
    const hints = await secretHints(db);
    const fromEnv = !hints.openrouter_api_key && !!ctx.config.OPENROUTER_API_KEY;
    return c.json({
      settings,
      secrets: Object.fromEntries(
        SECRET_NAMES.map((n) => [n, n === 'openrouter_api_key' && fromEnv ? { hint: 'definida no servidor', updatedAt: null } : (hints[n] ?? null)]),
      ),
    });
  });

  r.patch('/settings', owners, async (c) => {
    const patch = await readBody(c, SettingsSchema.partial());
    const user = c.get('user');
    const before = await loadSettings(db);
    const next = await saveSettings(db, patch, user.id).catch((e) => {
      throw new HttpError(422, errMsg(e));
    });
    if (before.sendMode !== next.sendMode) log.info('modo de envio alterado', { from: before.sendMode, to: next.sendMode, by: user.username });
    return c.json({ settings: next });
  });

  r.put('/secrets/:name', adminOnly, async (c) => {
    const name = c.req.param('name') as SecretName;
    if (!SECRET_NAMES.includes(name)) throw new HttpError(404, 'segredo desconhecido');
    const { value } = await readBody(c, z.object({ value: z.string().trim().max(500).nullable() }));
    await setSecret(db, ctx.config.APP_SECRET, name, value || null, c.get('user').id);
    return c.json({ ok: true });
  });

  r.post('/secrets/openrouter_api_key/test', owners, async (c) => {
    const key = await aiKey(ctx);
    if (!key) throw new HttpError(409, 'chave da OpenRouter não configurada');
    const res = await fetch('https://openrouter.ai/api/v1/key', { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) }).catch((e) => {
      throw new HttpError(502, `OpenRouter indisponível: ${errMsg(e)}`);
    });
    if (!res.ok) throw new HttpError(502, `OpenRouter recusou a chave (${res.status})`);
    const body = (await res.json().catch(() => ({}))) as { data?: { label?: string; limit?: number | null; usage?: number; limit_remaining?: number | null } };
    return c.json({ ok: true, label: body.data?.label ?? null, usage: body.data?.usage ?? null, limitRemaining: body.data?.limit_remaining ?? null });
  });

  // ---------- experts ----------

  r.get('/experts', async (c) => {
    const rows = await db<ExpertRow[]>`select * from experts order by id`;
    return c.json({
      experts: rows.map((e) => ({
        id: e.id,
        name: e.name,
        salesUrl: e.sales_url,
        supportAlert: e.support_alert,
        aiMode: e.ai_mode,
        aiPrompt: e.ai_prompt,
        aiPromptDefault: defaultKnowledge(e.name),
        aiRules: baseRules(e.name, e.sales_url),
      })),
    });
  });

  r.patch('/experts/:id', owners, async (c) => {
    const body = await readBody(
      c,
      z.object({
        name: z.string().trim().min(2).max(60).optional(),
        salesUrl: z.string().trim().url().optional(),
        supportAlert: z.boolean().optional(),
        aiMode: z.enum(['off', 'suggest', 'auto']).optional(),
        aiPrompt: z.string().max(8000).optional(),
      }),
    );
    const fields: Record<string, unknown> = {};
    if (body.name !== undefined) fields.name = body.name;
    if (body.salesUrl !== undefined) fields.sales_url = body.salesUrl;
    if (body.supportAlert !== undefined) fields.support_alert = body.supportAlert;
    if (body.aiMode !== undefined) fields.ai_mode = body.aiMode;
    if (body.aiPrompt !== undefined) fields.ai_prompt = body.aiPrompt;
    if (!Object.keys(fields).length) throw new HttpError(422, 'nada para alterar');
    const rows = await db`update experts set ${db(fields as never)} where id = ${c.req.param('id')} returning id`;
    if (!rows.length) throw new HttpError(404, 'expert não encontrado');
    return c.json({ ok: true });
  });

  // ---------- números da equipe ----------

  r.get('/team-numbers', async (c) => {
    const rows = await db<{ phone: string; label: string | null }[]>`select phone, label from team_numbers order by created_at`;
    const chips = await db<{ id: string; label: string; phone: string | null }[]>`select id, label, phone from instances where phone is not null`;
    return c.json({
      numbers: rows.map((n) => ({ phone: n.phone, phoneLabel: formatPhone(n.phone), label: n.label })),
      chips: chips.map((i) => ({ phone: i.phone, phoneLabel: formatPhone(i.phone), label: `chip ${i.label}` })),
    });
  });

  r.post('/team-numbers', owners, async (c) => {
    const body = await readBody(c, z.object({ phone: z.string(), label: z.string().trim().max(60).optional() }));
    const phone = normalizePhoneInput(body.phone);
    if (!phone) throw new HttpError(422, 'telefone inválido');
    await db`insert into team_numbers (phone, label) values (${phone}, ${body.label || null}) on conflict (phone) do update set label = excluded.label`;
    return c.json({ ok: true });
  });

  r.delete('/team-numbers/:phone', owners, async (c) => {
    await db`delete from team_numbers where phone = ${c.req.param('phone')}`;
    return c.json({ ok: true });
  });

  // ---------- compradores ----------

  r.get('/customers', async (c) => {
    const q = c.req.query('q')?.trim() ?? '';
    const digits = q.replace(/\D/g, '');
    const f = q ? db`where (name ilike ${`%${q}%`} or email ilike ${`%${q}%`} ${digits.length >= 4 ? db`or phone like ${`%${digits}%`}` : db``})` : db``;
    const rows = await db<{ id: string; phone: string | null; email: string | null; name: string | null; source: string; purchased_at: Date | null; created_at: Date }[]>`
      select id, phone, email, name, source, purchased_at, created_at from customers ${f} order by created_at desc limit 100`;
    const [count] = await db<{ total: number }[]>`select count(*)::int as total from customers`;
    return c.json({ total: count?.total ?? 0, customers: rows.map((x) => ({ ...x, phoneLabel: formatPhone(x.phone) })) });
  });

  r.post('/customers/import', owners, async (c) => {
    const { text, expertId } = await readBody(c, z.object({ text: z.string().max(2_000_000), expertId: z.string().nullable().optional() }));
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length > 20_000) throw new HttpError(422, 'no máximo 20.000 linhas por vez');
    let saved = 0;
    let invalid = 0;
    const phones: string[] = [];
    for (const line of lines) {
      const parts = line.split(/[;,\t]/).map((p) => p.trim()).filter(Boolean);
      const email = parts.find((p) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(p))?.toLowerCase() ?? null;
      const phonePart = parts.find((p) => p !== email && normalizePhoneInput(p));
      const phone = phonePart ? normalizePhoneInput(phonePart) : null;
      const name = parts.filter((p) => p !== email && p !== phonePart && !/^\d[\d\s()+-]*$/.test(p)).join(' ').slice(0, 120) || null;
      if (!phone && !email) {
        invalid++;
        continue;
      }
      if (phone) {
        await db`
          insert into customers (phone, email, name, expert_id, source) values (${phone}, ${email}, ${name}, ${expertId ?? null}, 'import')
          on conflict (phone) where phone is not null do update set email = coalesce(customers.email, excluded.email), name = coalesce(customers.name, excluded.name)`;
        phones.push(phone);
      } else {
        await db`insert into customers (email, name, expert_id, source) values (${email}, ${name}, ${expertId ?? null}, 'import') on conflict do nothing`;
      }
      saved++;
    }
    const variants = [...new Set(phones.flatMap(brVariants))];
    let moved = 0;
    if (variants.length) {
      const leads = await db<{ id: string }[]>`
        select id from leads where phone = any(${db.array(variants)}::text[]) and stage <> all(${db.array([...CLOSED_STAGES])}::text[])`;
      const user = c.get('user');
      for (const l of leads) {
        await db.begin(async (tx) => {
          const [lead] = await tx<LeadRow[]>`select * from leads where id = ${l.id} for update`;
          if (!lead || CLOSED_STAGES.includes(lead.stage)) return;
          await toAluno(tx, lead, { name: user.name, userId: user.id }, 'está na lista de compradores (importação)');
          moved++;
        });
      }
    }
    return c.json({ saved, invalid, movedToAluno: moved });
  });

  r.delete('/customers/:id', owners, async (c) => {
    await db`delete from customers where id = ${c.req.param('id')}`;
    return c.json({ ok: true });
  });

  // ---------- equipe (usuários) ----------

  r.get('/users', owners, async (c) => {
    const rows = await db<{ id: string; username: string; name: string; role: string; expert_id: string | null; active: boolean; must_change_password: boolean; last_login_at: Date | null }[]>`
      select id, username, name, role, expert_id, active, must_change_password, last_login_at from users order by created_at`;
    return c.json({
      users: rows.map((u) => ({
        id: u.id,
        username: u.username,
        name: u.name,
        role: u.role,
        expertId: u.expert_id,
        active: u.active,
        mustChangePassword: u.must_change_password,
        lastLoginAt: u.last_login_at,
      })),
    });
  });

  const Role = z.enum(['admin', 'dono', 'comercial', 'suporte']);

  r.post('/users', owners, async (c) => {
    const body = await readBody(
      c,
      z.object({
        username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,30}$/, 'use letras minúsculas, números, ponto ou hífen'),
        name: z.string().trim().min(2).max(60),
        role: Role,
        expertId: z.string().nullable().optional(),
      }),
    );
    if (body.role === 'admin' && c.get('user').role !== 'admin') throw new HttpError(403, 'só admin cria admin');
    const password = generatePassword();
    const rows = await db`
      insert into users (username, name, role, expert_id, password_hash, must_change_password)
      values (${body.username}, ${body.name}, ${body.role}, ${body.expertId ?? null}, ${await hashPassword(password)}, true)
      on conflict (username) do nothing returning id`;
    if (!rows.length) throw new HttpError(409, 'esse usuário já existe');
    return c.json({ username: body.username, temporaryPassword: password });
  });

  r.patch('/users/:id', owners, async (c) => {
    const body = await readBody(
      c,
      z.object({ name: z.string().trim().min(2).max(60).optional(), role: Role.optional(), active: z.boolean().optional(), expertId: z.string().nullable().optional() }),
    );
    const me = c.get('user');
    const id = c.req.param('id');
    if (id === me.id && (body.active === false || (body.role && body.role !== me.role))) throw new HttpError(409, 'você não pode desativar nem mudar o próprio papel');
    const [target] = await db<{ role: string }[]>`select role from users where id = ${id}`;
    if (!target) throw new HttpError(404, 'usuário não encontrado');
    if ((target.role === 'admin' || body.role === 'admin') && me.role !== 'admin') throw new HttpError(403, 'só admin altera admin');
    const fields: Record<string, unknown> = {};
    if (body.name !== undefined) fields.name = body.name;
    if (body.role !== undefined) fields.role = body.role;
    if (body.active !== undefined) fields.active = body.active;
    if (body.expertId !== undefined) fields.expert_id = body.expertId;
    if (!Object.keys(fields).length) throw new HttpError(422, 'nada para alterar');
    await db`update users set ${db(fields as never)} where id = ${id}`;
    if (body.active === false) await db`delete from sessions where user_id = ${id}`;
    return c.json({ ok: true });
  });

  r.post('/users/:id/reset-password', owners, async (c) => {
    const id = c.req.param('id');
    const [target] = await db<{ role: string; username: string }[]>`select role, username from users where id = ${id}`;
    if (!target) throw new HttpError(404, 'usuário não encontrado');
    if (target.role === 'admin' && c.get('user').role !== 'admin') throw new HttpError(403, 'só admin altera admin');
    const password = generatePassword();
    await db`update users set password_hash = ${await hashPassword(password)}, must_change_password = true where id = ${id}`;
    await db`delete from sessions where user_id = ${id}`;
    return c.json({ username: target.username, temporaryPassword: password });
  });

  // ---------- alertas ----------

  r.get('/alerts', async (c) => {
    const open = c.req.query('status') !== 'all';
    const rows = await db<{ id: string; kind: string; severity: string; title: string; body: string | null; lead_id: string | null; instance_id: string | null; created_at: Date; resolved_at: Date | null; resolved_by_name: string | null }[]>`
      select a.id, a.kind, a.severity, a.title, a.body, a.lead_id, a.instance_id, a.created_at, a.resolved_at, u.name as resolved_by_name
      from alerts a left join users u on u.id = a.resolved_by
      ${open ? db`where a.resolved_at is null` : db``}
      order by a.created_at desc limit 200`;
    return c.json({
      alerts: rows.map((a) => ({
        id: a.id,
        kind: a.kind,
        severity: a.severity,
        title: a.title,
        body: a.body,
        leadId: a.lead_id,
        instanceId: a.instance_id,
        createdAt: a.created_at,
        resolvedAt: a.resolved_at,
        resolvedBy: a.resolved_by_name,
      })),
    });
  });

  r.post('/alerts/:id/resolve', async (c) => {
    await db`update alerts set resolved_at = now(), resolved_by = ${c.get('user').id} where id = ${c.req.param('id')} and resolved_at is null`;
    return c.json({ ok: true });
  });

  r.post('/alerts/resolve-all', async (c) => {
    const { kind } = await readBody(c, z.object({ kind: z.string().optional() }));
    const rows = await db`
      update alerts set resolved_at = now(), resolved_by = ${c.get('user').id}
      where resolved_at is null ${kind ? db`and kind = ${kind}` : db``} returning id`;
    return c.json({ resolved: rows.length });
  });

  // ---------- lotes de reativação ----------

  r.get('/batches', async (c) => {
    const expert = expertParam(c);
    const rows = await db<{ id: string; expert_id: string; kind: string; segment: string; size: number; start_date: string; created_at: Date; created_by_name: string | null; stages: Record<string, number> | null }[]>`
      select b.id, b.expert_id, b.kind, b.segment, b.size, b.start_date, b.created_at, u.name as created_by_name,
        (select json_object_agg(stage, n) from (select stage, count(*)::int as n from leads where batch_id = b.id group by stage) x) as stages
      from batches b left join users u on u.id = b.created_by
      ${expert === 'all' ? db`` : db`where b.expert_id = ${expert}`}
      order by b.created_at desc limit 100`;
    return c.json({
      batches: rows.map((b) => ({
        id: b.id,
        expertId: b.expert_id,
        kind: b.kind,
        segment: b.segment,
        size: b.size,
        startDate: b.start_date,
        createdAt: b.created_at,
        createdBy: b.created_by_name,
        stages: b.stages ?? {},
      })),
    });
  });

  r.get('/batches/candidates', async (c) => {
    const expert = expertParam(c);
    if (expert === 'all') throw new HttpError(422, 'escolha o expert');
    const out: Record<string, number> = {};
    for (const seg of Object.keys(SEGMENTS) as (keyof typeof SEGMENTS)[]) out[seg] = (await reactivationCandidates(ctx, expert, seg, 5000)).length;
    return c.json({ segments: out });
  });

  r.post('/batches', requireRole('admin', 'dono', 'comercial'), async (c) => {
    const body = await readBody(
      c,
      z.object({ expertId: z.string(), segment: z.enum(Object.keys(SEGMENTS) as [keyof typeof SEGMENTS, ...(keyof typeof SEGMENTS)[]]), size: z.number().int().min(1).max(500) }),
    );
    const s = await loadSettings(db);
    if (s.sendMode === 'off') throw new HttpError(409, 'os envios estão desligados: o lote ia pular todos os toques');
    await getExpert(db, body.expertId).catch(() => {
      throw new HttpError(422, 'expert inválido');
    });
    const ids = await reactivationCandidates(ctx, body.expertId, body.segment, body.size);
    if (!ids.length) throw new HttpError(409, 'nenhum lead disponível nesse segmento');
    const res = await createBatch(ctx, s, body.expertId, ids, 'manual', body.segment, c.get('user').id);
    return c.json(res);
  });

  return r;
}
