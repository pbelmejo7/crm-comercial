import type { Q } from '../db';
import { AUTO_VARIABLES, firstName, placeholdersIn, renderTemplate } from '../domain/template';
import { addEvent } from './history';
import type { ExpertRow, FlowRow, FlowStepRow, LeadRow } from './types';

export async function getFlow(db: Q, id: string): Promise<{ flow: FlowRow; steps: FlowStepRow[] } | null> {
  const [flow] = await db<FlowRow[]>`select * from flows where id = ${id}`;
  if (!flow) return null;
  const steps = await db<FlowStepRow[]>`select * from flow_steps where flow_id = ${id} order by position`;
  return { flow, steps };
}

export async function flowByCode(db: Q, expertId: string, code: string): Promise<FlowRow | null> {
  const [flow] = await db<FlowRow[]>`select * from flows where expert_id = ${expertId} and code = ${code}`;
  return flow ?? null;
}

export async function weeklyVariables(db: Q, expertId: string): Promise<Record<string, string>> {
  const rows = await db<{ key: string; value: string }[]>`select key, value from variables where expert_id = ${expertId}`;
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

export async function variablesFor(db: Q, lead: Pick<LeadRow, 'name' | 'push_name' | 'expert_id'>, expert: ExpertRow) {
  return {
    ...(await weeklyVariables(db, lead.expert_id)),
    NOME: firstName(lead.name) || firstName(lead.push_name),
    LINK: expert.sales_url,
  };
}

export interface RenderedStep {
  position: number;
  kind: 'text' | 'audio';
  text: string | null;
  audioId: string | null;
  delaySeconds: number;
}

export function renderSteps(steps: FlowStepRow[], vars: Record<string, string>): { steps: RenderedStep[]; missing: string[] } {
  const missing = new Set<string>();
  const out = steps.map((s) => {
    if (s.kind === 'audio') return { position: s.position, kind: 'audio' as const, text: null, audioId: s.audio_id, delaySeconds: s.delay_seconds };
    const r = renderTemplate(s.body ?? '', vars);
    r.missing.forEach((m) => missing.add(m));
    return { position: s.position, kind: 'text' as const, text: r.text, audioId: null, delaySeconds: s.delay_seconds };
  });
  return { steps: out, missing: [...missing] };
}

/** Chaves usadas nos fluxos do expert, fora as que o sistema preenche. */
export async function variableKeys(db: Q, expertId: string): Promise<string[]> {
  const rows = await db<{ body: string }[]>`
    select s.body from flow_steps s join flows f on f.id = s.flow_id
    where f.expert_id = ${expertId} and s.kind = 'text'`;
  const keys = new Set<string>();
  for (const r of rows) for (const k of placeholdersIn(r.body)) if (!(AUTO_VARIABLES as readonly string[]).includes(k)) keys.add(k);
  const stored = await db<{ key: string }[]>`select key from variables where expert_id = ${expertId}`;
  stored.forEach((r) => keys.add(r.key));
  return [...keys].sort();
}

/** Grava as variáveis da semana. Fluxos ↻ que usam uma variável alterada ganham nova edição (podem sair de novo para quem já recebeu). */
export async function setVariables(db: Q, expertId: string, values: Record<string, string>, userId: string | null): Promise<string[]> {
  const current = await weeklyVariables(db, expertId);
  const changed: string[] = [];
  for (const [key, raw] of Object.entries(values)) {
    const value = raw.trim();
    if ((current[key] ?? '') === value) continue;
    changed.push(key);
    await db`
      insert into variables (expert_id, key, value, updated_at, updated_by) values (${expertId}, ${key}, ${value}, now(), ${userId})
      on conflict (expert_id, key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`;
  }
  if (!changed.length) return [];
  const recurring = await db<{ id: string; code: string; body: string | null }[]>`
    select f.id, f.code, s.body from flows f join flow_steps s on s.flow_id = f.id
    where f.expert_id = ${expertId} and f.recurring and s.kind = 'text'`;
  const bump = new Set<string>();
  for (const r of recurring) if (r.body && placeholdersIn(r.body).some((k) => changed.includes(k))) bump.add(r.id);
  if (bump.size) await db`update flows set edition = edition + 1, updated_at = now() where id = any(${db.array([...bump])}::uuid[])`;
  return changed;
}

export interface StepInput {
  kind: 'text' | 'audio';
  body?: string | null;
  audioId?: string | null;
  delaySeconds: number;
}

export async function saveFlow(db: Q, flowId: string, input: { name: string; active: boolean; steps: StepInput[] }, userId: string | null) {
  const [flow] = await db<FlowRow[]>`select * from flows where id = ${flowId} for update`;
  if (!flow) throw new Error('fluxo não encontrado');
  await db`delete from flow_steps where flow_id = ${flowId}`;
  let position = 1;
  for (const s of input.steps) {
    await db`
      insert into flow_steps (flow_id, position, kind, body, audio_id, delay_seconds)
      values (${flowId}, ${position++}, ${s.kind}, ${s.kind === 'text' ? (s.body ?? '').trim() : null}, ${s.kind === 'audio' ? (s.audioId ?? null) : null}, ${s.delaySeconds})`;
  }
  await db`
    update flows set name = ${input.name}, active = ${input.active}, needs_review = false, updated_at = now(), updated_by = ${userId},
                     edition = case when recurring then edition + 1 else edition end
    where id = ${flowId}`;
}

export async function leadForPreview(db: Q, leadId: string | null, expertId: string): Promise<Pick<LeadRow, 'name' | 'push_name' | 'expert_id'>> {
  if (leadId) {
    const [l] = await db<LeadRow[]>`select * from leads where id = ${leadId}`;
    if (l) return l;
  }
  return { name: 'Maria', push_name: null, expert_id: expertId };
}

export async function logFlowEvent(db: Q, leadId: string, detail: string) {
  await addEvent(db, leadId, 'flow', { name: 'disparo' }, { detail });
}
