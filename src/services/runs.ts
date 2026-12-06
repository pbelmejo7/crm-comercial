import type { Db, Q } from '../db';
import { touchAt } from '../domain/rules';
import { localDate } from '../time';
import { addEvent } from './history';
import { getLead, moveToStep, setStage } from './leads';
import type { Settings } from './settings';
import { SYSTEM, type Actor, type FlowRow, type LeadRow, type RunRow } from './types';

export const TOUCH_LABEL: Record<string, string> = {
  '00': 'entrada',
  d0: 'D0',
  d1: 'D1',
  d2: 'D2',
  d3: 'D3',
  d5: 'D5',
  d7: 'D7',
  r1: 'reativação · toque 1',
  r2: 'reativação · toque 2',
  r3: 'reativação · toque 3',
  r_fim: 'fim da reativação',
  n1: 'nutrição 1',
  n2: 'nutrição 2',
  n3: 'nutrição 3',
  n4: 'nutrição 4',
  manual: 'manual',
};

export async function defaultInstanceId(db: Q, expertId: string): Promise<string | null> {
  const [i] = await db<{ id: string }[]>`
    select id from instances where expert_id = ${expertId}
    order by (status = 'open') desc, sending_enabled desc, created_at limit 1`;
  return i?.id ?? null;
}

export interface CreateRunResult {
  run: RunRow | null;
  existing: RunRow | null;
}

/**
 * Cria o disparo de um fluxo para o lead. O mesmo fluxo (na mesma edição) nunca sai duas vezes:
 * a unique (lead, fluxo, edição) garante isso no banco. Disparo cancelado ou com falha pode ser rearmado.
 */
export async function createRun(
  db: Q,
  s: Settings,
  lead: LeadRow,
  flow: FlowRow,
  touch: string,
  now: Date,
  opts: { manual?: boolean; userId?: string | null } = {},
): Promise<CreateRunResult> {
  const edition = flow.recurring ? flow.edition : 0;
  const status = opts.manual ? 'scheduled' : s.sendMode === 'live' ? 'scheduled' : s.sendMode === 'approval' ? 'awaiting_approval' : 'skipped';
  const skipReason = status === 'skipped' ? 'envios desligados' : null;
  const instanceId = lead.instance_id ?? (await defaultInstanceId(db, lead.expert_id));
  const finishedAt = status === 'skipped' ? now : null;
  const rows = await db<RunRow[]>`
    insert into flow_runs (lead_id, flow_id, edition, instance_id, touch, touch_date, status, scheduled_for, skip_reason, created_by, finished_at)
    values (${lead.id}, ${flow.id}, ${edition}, ${instanceId}, ${touch}, ${localDate(now)}, ${status}, ${now}, ${skipReason},
            ${opts.userId ?? null}, ${finishedAt})
    on conflict (lead_id, flow_id, edition) do update set
      instance_id = excluded.instance_id, touch = excluded.touch, touch_date = excluded.touch_date, status = excluded.status,
      scheduled_for = excluded.scheduled_for, skip_reason = excluded.skip_reason, created_by = excluded.created_by,
      steps_sent = 0, attempts = 0, last_error = null, approved_by = null, approved_at = null, started_at = null,
      finished_at = excluded.finished_at, created_at = now()
    where flow_runs.status in ('cancelled', 'failed')
    returning *`;
  if (rows[0]) return { run: rows[0], existing: null };
  const [existing] = await db<RunRow[]>`select * from flow_runs where lead_id = ${lead.id} and flow_id = ${flow.id} and edition = ${edition}`;
  return { run: null, existing: existing ?? null };
}

/** Depois que o toque saiu (ou foi pulado de vez), o lead anda para o próximo toque da trilha. */
export async function advanceAfterRun(db: Q, s: Settings, lead: LeadRow, run: Pick<RunRow, 'touch'>, now: Date, actor: Actor = SYSTEM) {
  if (run.touch === 'manual') return lead;
  if (run.touch === '00') {
    return lead.stage === 'novo' ? setStage(db, lead, 'atendimento', {}, actor, '1º contato resolvido') : lead;
  }
  if (!lead.track || lead.track_step === null || !lead.track_anchor) return lead;
  if (touchAt(lead.track, lead.track_step)?.key !== run.touch) return lead;
  return moveToStep(db, s, lead, lead.track, lead.track_anchor, lead.track_step + 1, now, actor);
}

export async function approveRun(db: Q, runId: string, userId: string, now: Date): Promise<boolean> {
  const rows = await db`
    update flow_runs set status = 'scheduled', approved_by = ${userId}, approved_at = ${now}, scheduled_for = ${now}
    where id = ${runId} and status = 'awaiting_approval'
    returning id`;
  return rows.length > 0;
}

export async function rejectRun(db: Db, s: Settings, runId: string, actor: Actor, now: Date): Promise<boolean> {
  return db.begin(async (tx) => {
    const [run] = await tx<RunRow[]>`
      update flow_runs set status = 'skipped', skip_reason = ${`não aprovado por ${actor.name}`}, finished_at = now()
      where id = ${runId} and status = 'awaiting_approval'
      returning *`;
    if (!run) return false;
    const lead = await getLead(tx, run.lead_id, true);
    if (lead) {
      await addEvent(tx, lead.id, 'touch_skipped', actor, { detail: `${TOUCH_LABEL[run.touch] ?? run.touch} não aprovado` });
      await advanceAfterRun(tx, s, lead, run, now, actor);
    }
    return true;
  }) as Promise<boolean>;
}
