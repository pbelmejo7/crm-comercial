import type { Q } from '../db';
import { getMedia } from './media';
import type { Ctx, InstanceRow, LeadRow } from './types';

export class SendError extends Error {}

export function typingDelayMs(text: string): number {
  return Math.min(7000, Math.max(1500, 1200 + text.length * 35));
}

export function preview(type: string, text: string | null): string {
  const label: Record<string, string> = { audio: '🎤 Áudio', image: '📷 Imagem', video: '🎬 Vídeo', document: '📄 Documento', sticker: 'Figurinha' };
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (type === 'text' || type === 'other') return t.slice(0, 140);
  return t ? `${label[type] ?? type}: ${t}`.slice(0, 140) : (label[type] ?? type);
}

/** Chip pelo qual a conversa acontece. Sem chip definido, usa o chip principal do expert e grava no lead. */
export async function sendTarget(db: Q, lead: LeadRow): Promise<{ instance: InstanceRow; number: string }> {
  let instance: InstanceRow | undefined;
  if (lead.instance_id) {
    [instance] = await db<InstanceRow[]>`select * from instances where id = ${lead.instance_id}`;
  } else {
    [instance] = await db<InstanceRow[]>`
      select * from instances where expert_id = ${lead.expert_id}
      order by (status = 'open') desc, sending_enabled desc, created_at limit 1`;
    if (instance) await db`update leads set instance_id = ${instance.id} where id = ${lead.id} and instance_id is null`;
  }
  if (!instance) throw new SendError('nenhum chip cadastrado para este expert');
  const number = lead.phone ?? lead.wa_lid;
  if (!number) throw new SendError('lead sem número');
  return { instance, number };
}

interface RecordInput {
  lead: LeadRow;
  instanceId: string;
  waId: string;
  type: 'text' | 'audio';
  body: string | null;
  mediaId: string | null;
  mime: string | null;
  origin: 'crm' | 'fluxo' | 'ia' | 'sistema';
  runId: string | null;
  userId: string | null;
  timestamp: Date;
  queuedId?: string | null;
}

export async function recordOutbound(db: Q, r: RecordInput) {
  if (r.queuedId) {
    await db`
      update messages set wa_id = ${r.waId}, instance_id = ${r.instanceId}, status = 'sent', wa_timestamp = ${r.timestamp}, error = null
      where id = ${r.queuedId}`;
  } else {
    await db`
      insert into messages (lead_id, instance_id, wa_id, direction, origin, type, body, media_id, media_mime, status, run_id, sent_by, wa_timestamp)
      values (${r.lead.id}, ${r.instanceId}, ${r.waId}, 'out', ${r.origin}, ${r.type}, ${r.body}, ${r.mediaId}, ${r.mime}, 'sent',
              ${r.runId}, ${r.userId}, ${r.timestamp})
      on conflict (instance_id, wa_id) where wa_id is not null
      do update set origin = excluded.origin, run_id = coalesce(excluded.run_id, messages.run_id), sent_by = coalesce(excluded.sent_by, messages.sent_by)`;
  }
  const pv = preview(r.type, r.body);
  await db`
    update leads set
      last_outbound_at = greatest(coalesce(last_outbound_at, ${r.timestamp}), ${r.timestamp}),
      last_message_dir = case when last_message_at is null or last_message_at <= ${r.timestamp} then 'out' else last_message_dir end,
      last_message_preview = case when last_message_at is null or last_message_at <= ${r.timestamp} then ${pv} else last_message_preview end,
      last_message_at = greatest(coalesce(last_message_at, ${r.timestamp}), ${r.timestamp}),
      unread_count = 0,
      updated_at = now()
    where id = ${r.lead.id}`;
  await db`update instances set last_send_at = now() where id = ${r.instanceId}`;
}

interface SendOpts {
  origin: 'crm' | 'fluxo' | 'ia' | 'sistema';
  runId?: string | null;
  userId?: string | null;
  delayMs?: number;
  queuedId?: string | null;
}

export async function sendTextNow(ctx: Ctx, lead: LeadRow, text: string, opts: SendOpts) {
  const { instance, number } = await sendTarget(ctx.db, lead);
  if (instance.status !== 'open') throw new SendError(`chip ${instance.label} desconectado`);
  const sent = await ctx.evo.sendText(instance.id, number, text, opts.delayMs ?? typingDelayMs(text));
  await recordOutbound(ctx.db, {
    lead,
    instanceId: instance.id,
    waId: sent.waId,
    type: 'text',
    body: text,
    mediaId: null,
    mime: null,
    origin: opts.origin,
    runId: opts.runId ?? null,
    userId: opts.userId ?? null,
    timestamp: sent.timestamp,
    queuedId: opts.queuedId ?? null,
  });
  return sent;
}

export async function sendAudioNow(ctx: Ctx, lead: LeadRow, audio: { mediaId: string; seconds: number | null }, opts: SendOpts) {
  const { instance, number } = await sendTarget(ctx.db, lead);
  if (instance.status !== 'open') throw new SendError(`chip ${instance.label} desconectado`);
  const media = await getMedia(ctx.db, audio.mediaId);
  if (!media) throw new SendError('áudio não encontrado');
  const recording = Math.min(8000, Math.max(2000, (audio.seconds ?? 4) * 400));
  const sent = await ctx.evo.sendAudio(instance.id, number, media.data.toString('base64'), opts.delayMs ?? recording);
  await recordOutbound(ctx.db, {
    lead,
    instanceId: instance.id,
    waId: sent.waId,
    type: 'audio',
    body: null,
    mediaId: audio.mediaId,
    mime: media.mime,
    origin: opts.origin,
    runId: opts.runId ?? null,
    userId: opts.userId ?? null,
    timestamp: sent.timestamp,
  });
  return sent;
}
