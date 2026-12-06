import { Hono } from 'hono';
import { z } from 'zod';
import { flowCodeForTouch, TRACKS, type TouchKey, type Track } from '../../domain/rules';
import { AUTO_VARIABLES, placeholdersIn } from '../../domain/template';
import { getFlow, leadForPreview, renderSteps, saveFlow, setVariables, variableKeys, variablesFor } from '../../services/flows';
import { getExpert, getLead } from '../../services/leads';
import { MAX_MEDIA_BYTES, oggDurationSeconds, storeMedia } from '../../services/media';
import { approveRun, rejectRun, TOUCH_LABEL } from '../../services/runs';
import { loadSettings } from '../../services/settings';
import type { Ctx, FlowRow, RunRow } from '../../services/types';
import { localDate } from '../../time';
import { requireRole, type AppEnv } from '../auth';
import { runView } from '../dto';
import { HttpError, byExpert, expertParam, readBody } from '../util';

const editors = requireRole('admin', 'dono');
const approvers = requireRole('admin', 'dono', 'comercial');

/** Fluxo de cada toque, com a condição quando depende do perfil ou do grupo do lote. */
function flowsForTouch(key: TouchKey): { code: string; when: string | null }[] {
  const nunca = flowCodeForTouch(key, { profile: 'nunca_vendeu', variant: null });
  const ja = flowCodeForTouch(key, { profile: 'ja_vende', variant: null });
  if (nunca && ja && nunca !== ja) return [{ code: nunca, when: 'nunca vendeu ou sem perfil' }, { code: ja, when: 'já vende' }];
  const groups = (['A', 'B', 'C'] as const).map((v) => ({ v, code: flowCodeForTouch(key, { profile: null, variant: v }) }));
  if (new Set(groups.map((g) => g.code)).size > 1) return groups.filter((g) => g.code).map((g) => ({ code: g.code!, when: `grupo ${g.v}` }));
  const code = flowCodeForTouch(key, { profile: null, variant: null });
  return code ? [{ code, when: null }] : [];
}

export function flowRoutes(ctx: Ctx) {
  const r = new Hono<AppEnv>();
  const db = ctx.db;

  r.get('/flow-map', async (c) => {
    const s = await loadSettings(db);
    const tracks = Object.fromEntries(
      (Object.keys(TRACKS) as Track[]).map((t) => [t, TRACKS[t].map((x) => ({ key: x.key, day: x.day, flows: flowsForTouch(x.key) }))]),
    );
    return c.json({
      tracks,
      timing: {
        sendMode: s.sendMode,
        windowStart: s.windowStart,
        windowEnd: s.windowEnd,
        cadenceTime: s.cadenceTime,
        spreadMinutes: s.spreadMinutes,
        minGapHours: s.minGapHours,
        firstFlowDelaySeconds: s.firstFlowDelaySeconds,
        firstFlowMaxAgeMinutes: s.firstFlowMaxAgeMinutes,
        hotWindowMinutes: s.hotWindowMinutes,
        conversaStallHours: s.conversaStallHours,
        autoReactivation: s.autoReactivation,
        reactivationAfterDays: s.reactivationAfterDays,
        aiDebounceSeconds: s.aiDebounceSeconds,
        hotHandoffMinutes: s.hotHandoffMinutes,
        teamTakeoverMinutes: s.teamTakeoverMinutes,
        studentAckMinutes: s.studentAckMinutes,
      },
    });
  });

  r.get('/flows', async (c) => {
    const expert = expertParam(c);
    const rows = await db<(FlowRow & { steps: number; audios: number; sent: number })[]>`
      select f.*,
        (select count(*)::int from flow_steps s where s.flow_id = f.id) as steps,
        (select count(*)::int from flow_steps s where s.flow_id = f.id and s.kind = 'audio') as audios,
        (select count(*)::int from flow_runs r where r.flow_id = f.id and r.status = 'sent') as sent
      from flows f where true ${byExpert(db, expert, 'f.expert_id')}
      order by f.expert_id, f.code`;
    return c.json({
      flows: rows.map((f) => ({
        id: f.id,
        expertId: f.expert_id,
        code: f.code,
        name: f.name,
        usage: f.usage,
        recurring: f.recurring,
        edition: f.edition,
        active: f.active,
        needsReview: f.needs_review,
        steps: f.steps,
        audios: f.audios,
        sent: f.sent,
        updatedAt: f.updated_at,
      })),
    });
  });

  r.get('/flows/:id', async (c) => {
    const loaded = await getFlow(db, c.req.param('id'));
    if (!loaded) throw new HttpError(404, 'fluxo não encontrado');
    const { flow, steps } = loaded;
    const vars = new Set<string>();
    for (const s of steps) if (s.kind === 'text' && s.body) placeholdersIn(s.body).forEach((k) => vars.add(k));
    return c.json({
      flow: {
        id: flow.id,
        expertId: flow.expert_id,
        code: flow.code,
        name: flow.name,
        usage: flow.usage,
        recurring: flow.recurring,
        edition: flow.edition,
        active: flow.active,
        needsReview: flow.needs_review,
        updatedAt: flow.updated_at,
      },
      steps: steps.map((s) => ({ id: s.id, kind: s.kind, body: s.body, audioId: s.audio_id, delaySeconds: s.delay_seconds })),
      variables: [...vars].sort(),
    });
  });

  const StepSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('text'), body: z.string().trim().min(1).max(4000), delaySeconds: z.number().int().min(0).max(120) }),
    z.object({ kind: z.literal('audio'), audioId: z.string().uuid(), delaySeconds: z.number().int().min(0).max(120) }),
  ]);

  r.put('/flows/:id', editors, async (c) => {
    const body = await readBody(c, z.object({ name: z.string().trim().min(1).max(120), active: z.boolean(), steps: z.array(StepSchema).max(12) }));
    if (body.active && !body.steps.length) throw new HttpError(422, 'fluxo ativo precisa de pelo menos uma mensagem');
    const id = c.req.param('id');
    await db.begin(async (tx) => {
      const [flow] = await tx<FlowRow[]>`select * from flows where id = ${id}`;
      if (!flow) throw new HttpError(404, 'fluxo não encontrado');
      const audioIds = body.steps.flatMap((s) => (s.kind === 'audio' ? [s.audioId] : []));
      if (audioIds.length) {
        const ok = await tx<{ id: string }[]>`
          select id from library_audios where id = any(${tx.array(audioIds)}::uuid[]) and expert_id = ${flow.expert_id}`;
        if (ok.length !== new Set(audioIds).size) throw new HttpError(422, 'áudio inválido para este expert');
      }
      await saveFlow(
        tx,
        id,
        {
          name: body.name,
          active: body.active,
          steps: body.steps.map((s) => (s.kind === 'text' ? { kind: 'text', body: s.body, delaySeconds: s.delaySeconds } : { kind: 'audio', audioId: s.audioId, delaySeconds: s.delaySeconds })),
        },
        c.get('user').id,
      );
    });
    return c.json({ ok: true });
  });

  r.post('/flows/:id/preview', async (c) => {
    const body = await readBody(c, z.object({ leadId: z.string().uuid().nullable().optional() }));
    const loaded = await getFlow(db, c.req.param('id'));
    if (!loaded) throw new HttpError(404, 'fluxo não encontrado');
    const expert = await getExpert(db, loaded.flow.expert_id);
    const lead = await leadForPreview(db, body.leadId ?? null, loaded.flow.expert_id);
    const rendered = renderSteps(loaded.steps, await variablesFor(db, lead, expert));
    const audioIds = rendered.steps.flatMap((s) => (s.audioId ? [s.audioId] : []));
    const audios = audioIds.length
      ? await db<{ id: string; name: string; media_id: string }[]>`select id, name, media_id from library_audios where id = any(${db.array(audioIds)}::uuid[])`
      : [];
    return c.json({
      steps: rendered.steps.map((s) => {
        const a = audios.find((x) => x.id === s.audioId);
        return { ...s, audioName: a?.name ?? null, mediaId: a?.media_id ?? null };
      }),
      missing: rendered.missing,
    });
  });

  r.get('/audios', async (c) => {
    const expert = expertParam(c);
    const rows = await db<{ id: string; expert_id: string; name: string; media_id: string; duration_seconds: string | null; created_at: Date; used: string[] | null }[]>`
      select a.id, a.expert_id, a.name, a.media_id, a.duration_seconds, a.created_at,
        (select array_agg(distinct f.code order by f.code) from flow_steps s join flows f on f.id = s.flow_id where s.audio_id = a.id) as used
      from library_audios a where true ${byExpert(db, expert, 'a.expert_id')}
      order by a.expert_id, a.name`;
    return c.json({
      audios: rows.map((a) => ({
        id: a.id,
        expertId: a.expert_id,
        name: a.name,
        mediaId: a.media_id,
        seconds: a.duration_seconds ? Number(a.duration_seconds) : null,
        usedIn: a.used ?? [],
        createdAt: a.created_at,
      })),
    });
  });

  r.post('/audios', editors, async (c) => {
    const form = await c.req.parseBody();
    const file = form.file;
    const expertId = typeof form.expertId === 'string' ? form.expertId : '';
    const name = typeof form.name === 'string' ? form.name.trim().slice(0, 80) : '';
    if (!(file instanceof File)) throw new HttpError(422, 'envie o arquivo de áudio');
    if (!name) throw new HttpError(422, 'dê um nome ao áudio');
    if (file.size === 0 || file.size > MAX_MEDIA_BYTES) throw new HttpError(422, 'o áudio precisa ter até 16 MB');
    const mime = file.type || 'audio/ogg';
    if (!mime.startsWith('audio/') && mime !== 'application/ogg') throw new HttpError(422, 'o arquivo não é de áudio');
    await getExpert(db, expertId).catch(() => {
      throw new HttpError(422, 'expert inválido');
    });
    const data = Buffer.from(await file.arrayBuffer());
    const clientSeconds = Number(form.seconds);
    const seconds = oggDurationSeconds(data) ?? (Number.isFinite(clientSeconds) && clientSeconds > 0 ? clientSeconds : null);
    const mediaId = await storeMedia(db, data, mime, file.name || null);
    const [row] = await db<{ id: string }[]>`
      insert into library_audios (expert_id, name, media_id, duration_seconds) values (${expertId}, ${name}, ${mediaId}, ${seconds})
      on conflict (expert_id, name) do nothing returning id`;
    if (!row) throw new HttpError(409, 'já existe um áudio com esse nome para este expert');
    return c.json({ id: row.id, mediaId, seconds });
  });

  r.patch('/audios/:id', editors, async (c) => {
    const { name } = await readBody(c, z.object({ name: z.string().trim().min(1).max(80) }));
    const rows = await db`update library_audios set name = ${name} where id = ${c.req.param('id')} returning id`.catch(() => {
      throw new HttpError(409, 'já existe um áudio com esse nome');
    });
    if (!rows.length) throw new HttpError(404, 'áudio não encontrado');
    return c.json({ ok: true });
  });

  r.delete('/audios/:id', editors, async (c) => {
    const id = c.req.param('id');
    const [used] = await db`select 1 from flow_steps where audio_id = ${id} limit 1`;
    if (used) throw new HttpError(409, 'esse áudio está em um fluxo: tire do fluxo antes de apagar');
    await db`delete from library_audios where id = ${id}`;
    return c.json({ ok: true });
  });

  r.get('/variables', async (c) => {
    const expert = expertParam(c);
    if (expert === 'all') throw new HttpError(422, 'escolha o expert');
    const keys = await variableKeys(db, expert);
    const values = await db<{ key: string; value: string; updated_at: Date; updated_by_name: string | null }[]>`
      select v.key, v.value, v.updated_at, u.name as updated_by_name from variables v left join users u on u.id = v.updated_by
      where v.expert_id = ${expert}`;
    const steps = await db<{ code: string; name: string; body: string }[]>`
      select f.code, f.name, s.body from flow_steps s join flows f on f.id = s.flow_id
      where f.expert_id = ${expert} and s.kind = 'text'`;
    return c.json({
      auto: AUTO_VARIABLES,
      variables: keys.map((key) => {
        const v = values.find((x) => x.key === key);
        const flows = [...new Set(steps.filter((s) => placeholdersIn(s.body).includes(key)).map((s) => s.code))].sort();
        return { key, value: v?.value ?? '', updatedAt: v?.updated_at ?? null, updatedBy: v?.updated_by_name ?? null, flows };
      }),
    });
  });

  r.put('/variables', editors, async (c) => {
    const body = await readBody(
      c,
      z.object({ expertId: z.string(), values: z.record(z.string().regex(/^[A-ZÀ-Ú0-9 ]{2,40}$/), z.string().max(1000)) }),
    );
    await getExpert(db, body.expertId).catch(() => {
      throw new HttpError(422, 'expert inválido');
    });
    const user = c.get('user');
    const changed = await db.begin(async (tx) => {
      const ch = await setVariables(tx, body.expertId, body.values, user.id);
      if (ch.length) {
        await tx`
          update alerts set resolved_at = now(), resolved_by = ${user.id}
          where kind = 'variables' and resolved_at is null
            and split_part(dedupe_key, ':', 2) in (select id::text from flows where expert_id = ${body.expertId})`;
      }
      return ch;
    });
    return c.json({ changed });
  });

  r.get('/runs', async (c) => {
    const expert = expertParam(c);
    const status = c.req.query('status') ?? 'awaiting_approval';
    const statuses = status === 'recent' ? ['sent', 'skipped', 'failed', 'cancelled'] : [status];
    const order = status === 'recent' ? db`order by coalesce(r.finished_at, r.created_at) desc` : db`order by r.scheduled_for, r.created_at`;
    const rows = await db<(RunRow & { flow_code: string; flow_name: string; lead_name: string | null; lead_push: string | null; lead_phone: string | null; expert_id: string })[]>`
      select r.*, f.code as flow_code, f.name as flow_name, l.name as lead_name, l.push_name as lead_push, l.phone as lead_phone, l.expert_id
      from flow_runs r join flows f on f.id = r.flow_id join leads l on l.id = r.lead_id
      where r.status = any(${db.array(statuses)}::text[]) ${byExpert(db, expert, 'l.expert_id')}
      ${order} limit 300`;
    return c.json({ runs: rows.map((r) => ({ ...runView(r), touchLabel: TOUCH_LABEL[r.touch] ?? r.touch })) });
  });

  r.get('/runs/:id/preview', async (c) => {
    const [run] = await db<RunRow[]>`select * from flow_runs where id = ${c.req.param('id')}`;
    if (!run) throw new HttpError(404, 'disparo não encontrado');
    const loaded = await getFlow(db, run.flow_id);
    const lead = await getLead(db, run.lead_id);
    if (!loaded || !lead) throw new HttpError(404, 'fluxo ou lead não encontrado');
    const expert = await getExpert(db, lead.expert_id);
    const rendered = renderSteps(loaded.steps, await variablesFor(db, lead, expert));
    const audioIds = rendered.steps.flatMap((s) => (s.audioId ? [s.audioId] : []));
    const audios = audioIds.length
      ? await db<{ id: string; name: string; media_id: string }[]>`select id, name, media_id from library_audios where id = any(${db.array(audioIds)}::uuid[])`
      : [];
    return c.json({
      steps: rendered.steps.map((s) => {
        const a = audios.find((x) => x.id === s.audioId);
        return { ...s, audioName: a?.name ?? null, mediaId: a?.media_id ?? null };
      }),
      missing: rendered.missing,
    });
  });

  r.post('/runs/:id/approve', approvers, async (c) => {
    const ok = await approveRun(db, c.req.param('id'), c.get('user').id, ctx.now());
    if (!ok) throw new HttpError(409, 'esse disparo não está mais aguardando aprovação');
    return c.json({ ok: true });
  });

  r.post('/runs/approve-all', approvers, async (c) => {
    const body = await readBody(c, z.object({ expertId: z.string().optional(), ids: z.array(z.string().uuid()).max(500).optional() }));
    const now = ctx.now();
    const idsF = body.ids?.length ? db`and r.id = any(${db.array(body.ids)}::uuid[])` : db``;
    const rows = await db`
      update flow_runs r set status = 'scheduled', approved_by = ${c.get('user').id}, approved_at = ${now}, scheduled_for = ${now}
      from leads l
      where l.id = r.lead_id and r.status = 'awaiting_approval' and r.touch_date = ${localDate(now)}
        ${body.expertId ? db`and l.expert_id = ${body.expertId}` : db``} ${idsF}
      returning r.id`;
    return c.json({ approved: rows.length });
  });

  r.post('/runs/:id/reject', approvers, async (c) => {
    const s = await loadSettings(db);
    const user = c.get('user');
    const ok = await rejectRun(db, s, c.req.param('id'), { name: user.name, userId: user.id }, ctx.now());
    if (!ok) throw new HttpError(409, 'esse disparo não está mais aguardando aprovação');
    return c.json({ ok: true });
  });

  r.post('/runs/:id/retry', approvers, async (c) => {
    const now = ctx.now();
    const rows = await db`
      update flow_runs set status = 'scheduled', scheduled_for = ${now}, touch_date = ${localDate(now)}, last_error = null, finished_at = null,
             approved_by = ${c.get('user').id}, approved_at = ${now}
      where id = ${c.req.param('id')} and status = 'failed'
      returning id`;
    if (!rows.length) throw new HttpError(409, 'só dá para reenviar disparo com falha');
    return c.json({ ok: true });
  });

  return r;
}
