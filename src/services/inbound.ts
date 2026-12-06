import type { Q } from '../db';
import { detect } from '../domain/detect';
import { CLOSED_STAGES, type Stage } from '../domain/stages';
import { dedupeKey, parseWebhook, type ConnectionEvent, type MessageEvent, type QrEvent, type StatusEvent } from '../evolution/parse';
import { errMsg, log } from '../log';
import { raiseAlert, resolveAlerts } from './history';
import { applySignals, createLead, findLeadByContact, getExpert, isCustomer, isTeamNumber, onLeadReply, supportAlert } from './leads';
import { MAX_MEDIA_BYTES, storeMedia } from './media';
import { preview } from './outbound';
import { loadSettings } from './settings';
import { SYSTEM, type Ctx, type InstanceRow, type LeadRow } from './types';

/** Evento guardado: a mídia já foi para a tabela media e o base64 sai do payload. */
export type StoredMessage = Omit<MessageEvent, 'base64' | 'timestamp'> & { timestamp: string; mediaId: string | null };
type Stored = StoredMessage | StatusEvent | ConnectionEvent | QrEvent;

const FROM_ME_DELAY_MS = 5_000;
const VIA_API_DELAY_MS = 10_000;

/** Recebe o corpo do webhook da Evolution, guarda cada evento (idempotente) e devolve os ids prontos para processar já. */
export async function ingestWebhook(ctx: Ctx, body: unknown): Promise<string[]> {
  const ready: string[] = [];
  for (const ev of parseWebhook(body)) {
    let payload: Stored;
    let processAfter = ctx.now();
    if (ev.kind === 'message') {
      let mediaId: string | null = null;
      if (ev.base64) {
        const buf = Buffer.from(ev.base64, 'base64');
        if (buf.length > 0 && buf.length <= MAX_MEDIA_BYTES) mediaId = await storeMedia(ctx.db, buf, ev.mime ?? 'application/octet-stream');
      }
      const { base64: _omit, timestamp, ...rest } = ev;
      payload = { ...rest, timestamp: timestamp.toISOString(), mediaId };
      if (ev.fromMe) processAfter = new Date(processAfter.getTime() + (ev.viaApi ? VIA_API_DELAY_MS : FROM_ME_DELAY_MS));
    } else {
      payload = ev;
    }
    const rows = await ctx.db<{ id: string }[]>`
      insert into wa_events (instance_id, event, dedupe_key, payload, process_after)
      values (${ev.instance}, ${ev.kind}, ${dedupeKey(ev)}, ${ctx.db.json(payload as never)}, ${processAfter})
      on conflict (dedupe_key) where dedupe_key is not null do nothing
      returning id`;
    if (rows[0] && processAfter <= ctx.now()) ready.push(rows[0].id);
  }
  return ready;
}

export async function processEvent(ctx: Ctx, id: string): Promise<void> {
  try {
    await ctx.db.begin(async (tx) => {
      const [row] = await tx<{ payload: Stored }[]>`
        select payload from wa_events
        where id = ${id} and processed_at is null and process_after <= ${ctx.now()}
        for update skip locked`;
      if (!row) return;
      const note = await applyEvent(tx, ctx, row.payload);
      await tx`update wa_events set processed_at = now(), error = ${note ?? null} where id = ${id}`;
    });
  } catch (e) {
    log.error('falha ao processar evento', { id, error: errMsg(e) });
    await ctx.db`
      update wa_events set attempts = attempts + 1, error = ${errMsg(e)},
             process_after = now() + make_interval(secs => 15 * (attempts + 1))
      where id = ${id}`;
  }
}

export async function processPendingEvents(ctx: Ctx, limit = 100): Promise<number> {
  const rows = await ctx.db<{ id: string }[]>`
    select id from wa_events
    where processed_at is null and process_after <= ${ctx.now()} and attempts < 8
    order by id limit ${limit}`;
  for (const r of rows) await processEvent(ctx, r.id);
  return rows.length;
}

async function applyEvent(db: Q, ctx: Ctx, ev: Stored): Promise<string | null> {
  switch (ev.kind) {
    case 'message':
      return applyMessage(db, ctx, ev);
    case 'status':
      return applyStatus(db, ev);
    case 'connection':
      return applyConnection(db, ev);
    case 'qrcode':
      await db`
        update instances set qr_code = ${ev.qr}, pairing_code = ${ev.pairingCode}, qr_updated_at = now(),
               status = case when status = 'open' then status else 'connecting' end
        where id = ${ev.instance}`;
      return null;
  }
}

const STATUS_RANK: Record<string, number> = { failed: -1, queued: 0, pending: 1, sent: 2, delivered: 3, read: 4, played: 5 };

async function applyStatus(db: Q, ev: StatusEvent): Promise<string | null> {
  const rank = STATUS_RANK[ev.status] ?? 0;
  await db`
    update messages set status = ${ev.status}
    where instance_id = ${ev.instance} and wa_id = ${ev.waId} and direction = 'out'
      and (case status when 'queued' then 0 when 'pending' then 1 when 'sent' then 2 when 'delivered' then 3
                       when 'read' then 4 when 'played' then 5 else 0 end) < ${rank}`;
  return null;
}

async function applyConnection(db: Q, ev: ConnectionEvent): Promise<string | null> {
  const [inst] = await db<InstanceRow[]>`select * from instances where id = ${ev.instance}`;
  if (!inst) return 'instância desconhecida';
  await db`
    update instances set
      status = ${ev.state},
      status_reason = ${ev.reason},
      status_changed_at = case when status <> ${ev.state} then now() else status_changed_at end,
      phone = coalesce(${ev.ownerPhone}, phone),
      qr_code = case when ${ev.state} = 'open' then null else qr_code end,
      pairing_code = case when ${ev.state} = 'open' then null else pairing_code end
    where id = ${ev.instance}`;
  if (ev.state === 'open') {
    await resolveAlerts(db, `chip:${ev.instance}`);
  } else if (ev.state === 'close' && ev.reason === '401') {
    await raiseAlert(db, {
      kind: 'chip',
      severity: 'critical',
      title: `WhatsApp ${inst.label} desconectado pelo celular`,
      body: 'O aparelho removeu o CRM dos dispositivos conectados. É preciso ler o QR de novo na tela Chips.',
      instanceId: inst.id,
      dedupeKey: `chip:${inst.id}`,
    });
  }
  return null;
}

async function applyMessage(db: Q, ctx: Ctx, ev: StoredMessage): Promise<string | null> {
  const [inst] = await db<InstanceRow[]>`select * from instances where id = ${ev.instance}`;
  if (!inst) return 'instância desconhecida';
  const [dup] = await db`select 1 from messages where instance_id = ${ev.instance} and wa_id = ${ev.waId}`;
  if (dup) return 'mensagem já registrada';

  const s = await loadSettings(db);
  const expert = await getExpert(db, inst.expert_id);
  const ts = new Date(ev.timestamp);
  let lead = await findLeadByContact(db, inst.expert_id, ev.phone, ev.lid);
  let isNew = false;

  if (!lead) {
    if (ev.viaApi) return 'envio pela API para contato sem lead';
    if (await isTeamNumber(db, ev.phone)) return 'número da equipe';
    if (ev.fromMe) {
      ({ lead } = await createLead(
        db,
        { expertId: inst.expert_id, instanceId: inst.id, phone: ev.phone, lid: ev.lid, source: 'equipe', stage: 'conversa', resumeStage: 'encerrado' },
        SYSTEM,
        'conversa iniciada pelo celular da equipe',
      ));
    } else {
      const sig = detect(ev.text);
      const customer = await isCustomer(db, ev.phone);
      const stage: Stage = customer || sig.support || sig.purchase ? 'aluno' : sig.optOut ? 'fora' : 'novo';
      const detail =
        stage === 'novo' ? 'chegou pelo WhatsApp' : customer ? 'já é comprador (lista de compradores)' : stage === 'fora' ? 'primeira mensagem pede para sair' : 'primeira mensagem é de aluno/suporte';
      const created = await createLead(
        db,
        {
          expertId: inst.expert_id,
          instanceId: inst.id,
          phone: ev.phone,
          lid: ev.lid,
          pushName: ev.pushName,
          source: 'whatsapp',
          stage,
          firstInboundAt: ts,
          hotUntil: stage === 'novo' ? new Date(ts.getTime() + s.hotWindowMinutes * 60_000) : null,
          profile: sig.profile,
          optedOutAt: stage === 'fora' ? ts : null,
        },
        SYSTEM,
        detail,
      );
      lead = created.lead;
      isNew = created.created;
      if (isNew && stage === 'aluno') await supportAlert(db, lead, expert, ev.text);
    }
  } else {
    const [updated] = await db<LeadRow[]>`
      update leads set
        phone = coalesce(phone, ${ev.phone}),
        wa_jid = coalesce(wa_jid, ${ev.phone ? `${ev.phone}@s.whatsapp.net` : null}),
        wa_lid = coalesce(wa_lid, ${ev.lid}),
        push_name = coalesce(${ev.fromMe ? null : ev.pushName}, push_name),
        instance_id = ${ev.fromMe ? (lead.instance_id ?? inst.id) : inst.id}
      where id = ${lead.id}
      returning *`;
    lead = updated!;
  }

  const direction = ev.fromMe ? 'out' : 'in';
  const origin = ev.fromMe ? (ev.viaApi ? 'crm' : 'celular') : 'lead';
  const readable = ev.type === 'audio' || (!ev.fromMe && (ev.type === 'image' || (ev.type === 'document' && ev.mime === 'application/pdf')));
  await db`
    insert into messages (lead_id, instance_id, wa_id, direction, origin, type, body, media_id, media_mime, transcript_status, status, wa_timestamp)
    values (${lead.id}, ${inst.id}, ${ev.waId}, ${direction}, ${origin}, ${ev.type}, ${ev.text}, ${ev.mediaId}, ${ev.mime},
            ${readable && ev.mediaId ? 'pending' : null}, ${ev.fromMe ? 'sent' : 'received'}, ${ts})
    on conflict (instance_id, wa_id) where wa_id is not null do nothing`;

  const pv = preview(ev.type, ev.text);
  if (ev.fromMe) {
    await db`
      update leads set
        last_outbound_at = greatest(coalesce(last_outbound_at, ${ts}), ${ts}),
        last_message_dir = case when last_message_at is null or last_message_at <= ${ts} then 'out' else last_message_dir end,
        last_message_preview = case when last_message_at is null or last_message_at <= ${ts} then ${pv} else last_message_preview end,
        last_message_at = greatest(coalesce(last_message_at, ${ts}), ${ts}),
        unread_count = 0, updated_at = now()
      where id = ${lead.id}`;
    return null;
  }

  const [agg] = await db<LeadRow[]>`
    update leads set
      first_inbound_at = coalesce(first_inbound_at, ${ts}),
      last_inbound_at = greatest(coalesce(last_inbound_at, ${ts}), ${ts}),
      last_message_dir = case when last_message_at is null or last_message_at <= ${ts} then 'in' else last_message_dir end,
      last_message_preview = case when last_message_at is null or last_message_at <= ${ts} then ${pv} else last_message_preview end,
      last_message_at = greatest(coalesce(last_message_at, ${ts}), ${ts}),
      unread_count = unread_count + 1, updated_at = now()
    where id = ${lead.id}
    returning *`;
  lead = agg!;
  if (isNew) return null;

  lead = await applySignals(db, s, lead, expert, ev.text, SYSTEM);
  if (!CLOSED_STAGES.includes(lead.stage)) await onLeadReply(db, lead, SYSTEM);
  return null;
}
