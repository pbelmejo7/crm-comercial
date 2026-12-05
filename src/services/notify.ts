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

const ICON: Record<string, string> = { critical: '🚨', warn: '⚠️', info: 'ℹ️' };

/**
 * Alertas novos saem pelo Telegram (quando configurado). Alerta de aluno/suporte também vai por WhatsApp
 * para o número do suporte, saindo do chip do expert (sem virar conversa de lead).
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
    const text = `${ICON[a.severity] ?? ''} ${a.title}${a.body ? `\n${a.body}` : ''}`;
    try {
      if (await sendTelegram(ctx, text)) telegram++;
    } catch (e) {
      log.warn('telegram falhou', { error: errMsg(e) });
    }
    if (a.kind === 'support' && s.supportAlertPhone && a.instance_id) {
      try {
        const [inst] = await ctx.db<{ status: string }[]>`select status from instances where id = ${a.instance_id}`;
        if (inst?.status === 'open') {
          await ctx.evo.sendText(a.instance_id, s.supportAlertPhone, `🔔 ${a.title}\n${a.body ?? ''}`.trim(), 1200);
          whatsapp++;
        }
      } catch (e) {
        log.warn('aviso de suporte por WhatsApp falhou', { error: errMsg(e) });
      }
    }
    await ctx.db`update alerts set notified_at = now() where id = ${a.id}`;
  }
  return { telegram, whatsapp };
}
