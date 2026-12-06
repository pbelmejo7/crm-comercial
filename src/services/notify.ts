import { errMsg, log } from '../log';
import { getSecret } from './secrets';
import { loadSettings } from './settings';
import type { Ctx } from './types';

/** Manda texto para o grupo/chat do Telegram configurado. Sem token ou chat, não faz nada e devolve false. */
export async function sendTelegram(ctx: Ctx, text: string): Promise<boolean> {
  const token = await getSecret(ctx.db, ctx.config.APP_SECRET, 'telegram_bot_token');
  const chatId = await getSecret(ctx.db, ctx.config.APP_SECRET, 'telegram_chat_id');
  if (!token || !chatId) return false;
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4000), disable_web_page_preview: true }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Telegram ${res.status}`);
  return true;
}

/** Chip conectado para mandar aviso à equipe: o preferido, se estiver conectado; senão o primeiro conectado (Cauã antes). */
export async function openInstanceId(ctx: Ctx, preferred: string | null): Promise<string | null> {
  const [row] = await ctx.db<{ id: string }[]>`
    select id from instances where status = 'open'
    order by (id = ${preferred ?? ''}) desc, (expert_id = 'caua') desc, id limit 1`;
  return row?.id ?? null;
}

/** Aviso por WhatsApp para números da equipe. Sai do chip do expert e não vira conversa de lead. */
export async function sendToTeam(ctx: Ctx, phones: string[], text: string, preferred: string | null): Promise<number> {
  if (!phones.length) return 0;
  const instance = await openInstanceId(ctx, preferred);
  if (!instance) throw new Error('nenhum chip conectado para mandar o aviso');
  let sent = 0;
  for (const phone of phones) {
    await ctx.evo.sendText(instance, phone, text, 1200);
    sent++;
  }
  return sent;
}

const ICON: Record<string, string> = { critical: '🚨', warn: '⚠️', info: 'ℹ️' };

/**
 * Alertas novos saem pelo Telegram (quando configurado). Por WhatsApp: aluno/suporte vai para o número do suporte
 * e lead quente vai para a Cibelly, com o link da conversa no CRM.
 */
export async function notifyTick(ctx: Ctx): Promise<{ telegram: number; whatsapp: number }> {
  const s = await loadSettings(ctx.db);
  const rows = await ctx.db<{ id: string; kind: string; severity: string; title: string; body: string | null; instance_id: string | null; lead_id: string | null }[]>`
    select id, kind, severity, title, body, instance_id, lead_id from alerts
    where notified_at is null and resolved_at is null and created_at > now() - interval '1 day'
    order by created_at limit 20`;
  let telegram = 0;
  let whatsapp = 0;
  for (const a of rows) {
    const link = a.lead_id && ctx.config.PUBLIC_URL ? `\n${ctx.config.PUBLIC_URL}/conversas/${a.lead_id}` : '';
    try {
      if (await sendTelegram(ctx, `${ICON[a.severity] ?? ''} ${a.title}${a.body ? `\n${a.body}` : ''}${link}`)) telegram++;
    } catch (e) {
      log.warn('telegram falhou', { error: errMsg(e) });
    }
    const phone = a.kind === 'support' ? s.supportAlertPhone : a.kind === 'hot' ? s.cibellyAlertPhone : '';
    if (phone) {
      try {
        const icon = a.kind === 'hot' ? '🔥' : '🔔';
        whatsapp += await sendToTeam(ctx, [phone], `${icon} ${a.title}\n${a.body ?? ''}${link}`.trim(), a.instance_id);
      } catch (e) {
        log.warn('aviso por WhatsApp falhou', { kind: a.kind, error: errMsg(e) });
      }
    }
    await ctx.db`update alerts set notified_at = now() where id = ${a.id}`;
  }
  return { telegram, whatsapp };
}
