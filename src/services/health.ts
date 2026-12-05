import { phoneFromJid } from '../domain/phone';
import { errMsg } from '../log';
import { raiseAlert, resolveAlerts } from './history';
import type { Ctx, InstanceRow } from './types';

/**
 * Confere o estado real de cada chip na Evolution (caso um webhook de conexão tenha se perdido),
 * a fila de eventos e a própria Evolution. Problema vira alerta; voltou ao normal, o alerta fecha.
 */
/** A Evolution leva cerca de 1 min para subir depois de um reinício: só alerta na segunda falha seguida. */
let evolutionFailures = 0;

export async function healthTick(ctx: Ctx) {
  const db = ctx.db;
  const instances = await db<InstanceRow[]>`select * from instances`;
  let evolutionUp = true;
  let remote: Awaited<ReturnType<Ctx['evo']['fetchInstances']>> = [];
  try {
    remote = await ctx.evo.fetchInstances();
    evolutionFailures = 0;
    await resolveAlerts(db, 'evolution:down');
  } catch (e) {
    evolutionUp = false;
    evolutionFailures++;
    if (evolutionFailures >= 2) {
      await raiseAlert(db, {
        kind: 'evolution',
        severity: 'critical',
        title: 'Evolution API não responde',
        body: `Sem a Evolution o CRM não recebe nem envia mensagens. Erro: ${errMsg(e)}`,
        dedupeKey: 'evolution:down',
      });
    }
  }

  if (evolutionUp) {
    for (const inst of instances) {
      const r = remote.find((x) => x.name === inst.id);
      const state = r ? (r.connectionStatus === 'open' ? 'open' : r.connectionStatus === 'connecting' ? 'connecting' : 'close') : 'close';
      const phone = phoneFromJid(r?.ownerJid ?? null);
      if (state !== inst.status || (phone && phone !== inst.phone)) {
        await db`
          update instances set status = ${state}, phone = coalesce(${phone}, phone),
                 status_changed_at = case when status <> ${state} then now() else status_changed_at end,
                 status_reason = case when status <> ${state} then 'conferido pelo monitor' else status_reason end
          where id = ${inst.id}`;
      }
      if (state === 'open') {
        await resolveAlerts(db, `chip:${inst.id}`);
      } else {
        const since = state !== inst.status ? new Date() : inst.status_changed_at;
        if (Date.now() - since.getTime() > 5 * 60_000) {
          await raiseAlert(db, {
            kind: 'chip',
            severity: 'critical',
            title: `WhatsApp ${inst.label} desconectado`,
            body: 'Abra a tela Chips e leia o QR com o celular do expert. Enquanto isso, nada entra nem sai por esse número.',
            instanceId: inst.id,
            dedupeKey: `chip:${inst.id}`,
          });
        }
      }
    }
  }

  const [backlog] = await db<{ pending: number; oldest: Date | null; failing: number }[]>`
    select count(*)::int as pending, min(received_at) as oldest,
           count(*) filter (where attempts >= 8)::int as failing
    from wa_events where processed_at is null`;
  if (backlog && backlog.oldest && Date.now() - backlog.oldest.getTime() > 10 * 60_000) {
    await raiseAlert(db, {
      kind: 'backlog',
      severity: 'critical',
      title: 'Mensagens recebidas paradas na fila',
      body: `${backlog.pending} eventos esperando, ${backlog.failing} com erro repetido. O worker pode estar parado.`,
      dedupeKey: 'backlog',
    });
  } else {
    await resolveAlerts(db, 'backlog');
  }

  return { evolutionUp, instances: instances.length, pendingEvents: backlog?.pending ?? 0 };
}

/** Limpeza de rotina: sessões vencidas, eventos brutos antigos, sugestões velhas. */
export async function cleanupTick(ctx: Ctx) {
  const db = ctx.db;
  const sessions = await db`delete from sessions where expires_at < now() returning 1`;
  const events = await db`delete from wa_events where processed_at < now() - interval '14 days' returning 1`;
  const suggestions = await db`update ai_suggestions set status = 'expired' where status = 'pending' and created_at < now() - interval '2 days' returning 1`;
  return { sessions: sessions.length, events: events.length, suggestions: suggestions.length };
}
