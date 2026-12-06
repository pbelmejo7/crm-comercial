import { isIgnorableJid, isLidJid, isPnJid, jidUser, onlyDigits, phoneFromJid } from '../domain/phone';

export type MsgType = 'text' | 'audio' | 'image' | 'video' | 'document' | 'sticker' | 'other';

export interface MessageEvent {
  kind: 'message';
  instance: string;
  fromMe: boolean;
  viaApi: boolean;
  waId: string;
  remoteJid: string;
  phone: string | null;
  lid: string | null;
  pushName: string | null;
  type: MsgType;
  text: string | null;
  mime: string | null;
  base64: string | null;
  seconds: number | null;
  timestamp: Date;
}

export interface StatusEvent {
  kind: 'status';
  instance: string;
  waId: string;
  status: 'sent' | 'delivered' | 'read' | 'played' | 'failed';
}

export interface ConnectionEvent {
  kind: 'connection';
  instance: string;
  state: 'open' | 'connecting' | 'close';
  reason: string | null;
  ownerPhone: string | null;
}

export interface QrEvent {
  kind: 'qrcode';
  instance: string;
  qr: string | null;
  pairingCode: string | null;
}

export type WaEvent = MessageEvent | StatusEvent | ConnectionEvent | QrEvent;

type Any = Record<string, any>;

export function eventName(body: unknown): string {
  const e = (body as Any)?.event;
  return typeof e === 'string' ? e.toLowerCase().replace(/_/g, '.') : '';
}

function unwrap(message: Any | undefined): Any | undefined {
  let m = message;
  for (let i = 0; i < 4 && m; i++) {
    const inner =
      m.ephemeralMessage?.message ??
      m.viewOnceMessage?.message ??
      m.viewOnceMessageV2?.message ??
      m.viewOnceMessageV2Extension?.message ??
      m.documentWithCaptionMessage?.message ??
      m.editedMessage?.message;
    if (!inner) break;
    m = { ...inner, base64: m.base64 ?? inner.base64 };
  }
  return m;
}

interface Content {
  type: MsgType;
  text: string | null;
  mime: string | null;
  seconds: number | null;
}

function content(m: Any | undefined): Content | null {
  if (!m) return null;
  if (typeof m.conversation === 'string') return { type: 'text', text: m.conversation, mime: null, seconds: null };
  if (m.extendedTextMessage) return { type: 'text', text: m.extendedTextMessage.text ?? '', mime: null, seconds: null };
  if (m.audioMessage) {
    const a = m.audioMessage;
    return { type: 'audio', text: null, mime: a.mimetype ?? 'audio/ogg', seconds: Number(a.seconds) || null };
  }
  if (m.imageMessage) return { type: 'image', text: m.imageMessage.caption ?? null, mime: m.imageMessage.mimetype ?? 'image/jpeg', seconds: null };
  if (m.videoMessage) return { type: 'video', text: m.videoMessage.caption ?? null, mime: m.videoMessage.mimetype ?? 'video/mp4', seconds: Number(m.videoMessage.seconds) || null };
  if (m.documentMessage) {
    const d = m.documentMessage;
    return { type: 'document', text: d.caption ?? d.fileName ?? null, mime: d.mimetype ?? 'application/octet-stream', seconds: null };
  }
  if (m.stickerMessage) return { type: 'sticker', text: null, mime: m.stickerMessage.mimetype ?? 'image/webp', seconds: null };
  if (m.contactMessage) return { type: 'other', text: `[contato] ${m.contactMessage.displayName ?? ''}`.trim(), mime: null, seconds: null };
  if (m.locationMessage) return { type: 'other', text: '[localização]', mime: null, seconds: null };
  if (m.buttonsResponseMessage) return { type: 'text', text: m.buttonsResponseMessage.selectedDisplayText ?? '', mime: null, seconds: null };
  if (m.listResponseMessage) return { type: 'text', text: m.listResponseMessage.title ?? '', mime: null, seconds: null };
  return null;
}

/** Telefone e LID do contato: o WhatsApp novo manda alguns contatos só pelo LID, com o número no campo "Alt". */
function contactIds(key: Any, data: Any): { phone: string | null; lid: string | null } {
  const remote: string = key.remoteJid ?? '';
  const alts: string[] = [key.remoteJidAlt, key.senderPn, key.participantAlt, data.remoteJidAlt, key.senderLid].filter(
    (x): x is string => typeof x === 'string',
  );
  const pnJid = isPnJid(remote) ? remote : alts.find(isPnJid);
  const lidJid = isLidJid(remote) ? remote : alts.find(isLidJid);
  return { phone: phoneFromJid(pnJid ?? null), lid: lidJid ? `${onlyDigits(jidUser(lidJid))}@lid` : null };
}

function parseMessage(instance: string, data: Any, viaApi: boolean): MessageEvent | null {
  const key: Any = data?.key ?? {};
  const remoteJid: string | undefined = key.remoteJid;
  if (!remoteJid || isIgnorableJid(remoteJid) || !key.id) return null;
  const m = unwrap(data.message);
  if (!m || m.protocolMessage || m.reactionMessage || m.pollUpdateMessage) return null;
  const c = content(m);
  if (!c) return null;
  const { phone, lid } = contactIds(key, data);
  if (!phone && !lid) return null;
  const ts = Number(data.messageTimestamp);
  const base64 = typeof m.base64 === 'string' ? m.base64 : typeof data.base64 === 'string' ? data.base64 : null;
  return {
    kind: 'message',
    instance,
    fromMe: !!key.fromMe,
    viaApi,
    waId: String(key.id),
    remoteJid,
    phone,
    lid,
    pushName: key.fromMe ? null : (data.pushName ?? null),
    type: c.type,
    text: c.text,
    mime: c.mime,
    base64,
    seconds: c.seconds,
    timestamp: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : new Date(),
  };
}

const STATUS: Record<string, StatusEvent['status']> = {
  ERROR: 'failed',
  SERVER_ACK: 'sent',
  DELIVERY_ACK: 'delivered',
  READ: 'read',
  PLAYED: 'played',
  '0': 'failed',
  '2': 'sent',
  '3': 'delivered',
  '4': 'read',
  '5': 'played',
};

export function parseWebhook(body: unknown): WaEvent[] {
  const b = (body ?? {}) as Any;
  const instance: string = b.instance ?? b.data?.instance ?? '';
  if (!instance) return [];
  const name = eventName(body);
  const data = b.data;

  if (name === 'messages.upsert' || name === 'send.message') {
    const items: Any[] = Array.isArray(data) ? data : Array.isArray(data?.messages) ? data.messages : [data];
    return items.map((d) => parseMessage(instance, d, name === 'send.message')).filter((e): e is MessageEvent => e !== null);
  }

  if (name === 'messages.update') {
    const items: Any[] = Array.isArray(data) ? data : [data];
    const out: StatusEvent[] = [];
    for (const d of items) {
      const waId = d?.keyId ?? d?.key?.id;
      const status = STATUS[String(d?.status ?? d?.update?.status ?? '')];
      if (waId && status) out.push({ kind: 'status', instance, waId: String(waId), status });
    }
    return out;
  }

  if (name === 'connection.update') {
    const state = data?.state;
    if (state !== 'open' && state !== 'connecting' && state !== 'close') return [];
    const owner = typeof data?.wuid === 'string' ? phoneFromJid(data.wuid) : null;
    const reason = data?.statusReason !== undefined && data?.statusReason !== null ? String(data.statusReason) : null;
    return [{ kind: 'connection', instance, state, reason, ownerPhone: owner }];
  }

  if (name === 'qrcode.updated') {
    const q = data?.qrcode ?? data ?? {};
    return [{ kind: 'qrcode', instance, qr: q.base64 ?? null, pairingCode: q.pairingCode ?? null }];
  }

  return [];
}

/** Chave para não processar o mesmo evento duas vezes (a Evolution reenvia em caso de falha). */
export function dedupeKey(ev: WaEvent): string | null {
  switch (ev.kind) {
    case 'message':
      return `msg:${ev.instance}:${ev.waId}:${ev.viaApi ? 'api' : 'up'}`;
    case 'status':
      return `st:${ev.instance}:${ev.waId}:${ev.status}`;
    default:
      return null;
  }
}
