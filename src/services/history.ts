import type { Q } from '../db';
import type { Actor } from './types';

export async function addEvent(
  db: Q,
  leadId: string,
  kind: string,
  actor: Actor,
  opts: { from?: string | null; to?: string | null; detail?: string | null; data?: unknown } = {},
) {
  await db`
    insert into lead_events (lead_id, kind, from_stage, to_stage, detail, data, actor, user_id)
    values (${leadId}, ${kind}, ${opts.from ?? null}, ${opts.to ?? null}, ${opts.detail ?? null},
            ${opts.data === undefined ? null : db.json(opts.data as never)}, ${actor.name}, ${actor.userId ?? null})`;
}

export interface AlertInput {
  kind: string;
  severity?: 'info' | 'warn' | 'critical';
  title: string;
  body?: string | null;
  leadId?: string | null;
  instanceId?: string | null;
  dedupeKey?: string | null;
}

/** Abre um alerta; com dedupeKey, não repete enquanto o anterior estiver aberto. */
export async function raiseAlert(db: Q, a: AlertInput): Promise<boolean> {
  const rows = await db`
    insert into alerts (kind, severity, title, body, lead_id, instance_id, dedupe_key)
    values (${a.kind}, ${a.severity ?? 'warn'}, ${a.title}, ${a.body ?? null}, ${a.leadId ?? null}, ${a.instanceId ?? null}, ${a.dedupeKey ?? null})
    on conflict (dedupe_key) where dedupe_key is not null and resolved_at is null do nothing
    returning id`;
  return rows.length > 0;
}

export async function resolveAlerts(db: Q, dedupeKey: string, userId: string | null = null) {
  await db`update alerts set resolved_at = now(), resolved_by = ${userId} where dedupe_key = ${dedupeKey} and resolved_at is null`;
}
