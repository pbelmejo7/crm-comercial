import type { Q } from '../db';
import { detect } from '../domain/detect';
import { brVariants, formatPhone } from '../domain/phone';
import {
  CADENCE_D2_STEP,
  d0AnchorFor,
  jitterFor,
  objectionAnchor,
  resolvePosition,
  stageForTouch,
  touchTime,
  type Track,
} from '../domain/rules';
import { REPLY_TO_CONVERSA, type Stage } from '../domain/stages';
import { localDate } from '../time';
import { addEvent, raiseAlert, resolveAlerts } from './history';
import { alertPhones, loadSettings, timing, type Settings } from './settings';
import type { Actor, ExpertRow, LeadRow } from './types';

export async function getLead(db: Q, id: string, lock = false): Promise<LeadRow | null> {
  const rows = lock
    ? await db<LeadRow[]>`select * from leads where id = ${id} for update`
    : await db<LeadRow[]>`select * from leads where id = ${id}`;
  return rows[0] ?? null;
}

export async function findLeadByContact(db: Q, expertId: string, phone: string | null, lid: string | null): Promise<LeadRow | null> {
  const variants = phone ? brVariants(phone) : [];
  const rows = await db<LeadRow[]>`
    select * from leads
    where expert_id = ${expertId} and (phone = any(${db.array(variants)}::text[]) or wa_lid = ${lid})
    order by created_at
    limit 1
    for update`;
  return rows[0] ?? null;
}

export async function isTeamNumber(db: Q, phone: string | null): Promise<boolean> {
  if (!phone) return false;
  const variants = brVariants(phone);
  if (alertPhones(await loadSettings(db)).some((p) => variants.includes(p))) return true;
  const v = db.array(variants);
  const [r] = await db<{ team: boolean }[]>`
    select exists(select 1 from team_numbers where phone = any(${v}::text[]))
        or exists(select 1 from instances where phone = any(${v}::text[])) as team`;
  return !!r?.team;
}

export async function isCustomer(db: Q, phone: string | null): Promise<boolean> {
  if (!phone) return false;
  const [r] = await db<{ c: boolean }[]>`select exists(select 1 from customers where phone = any(${db.array(brVariants(phone))}::text[])) as c`;
  return !!r?.c;
}

export async function getExpert(db: Q, id: string): Promise<ExpertRow> {
  const [e] = await db<ExpertRow[]>`select * from experts where id = ${id}`;
  if (!e) throw new Error(`expert desconhecido: ${id}`);
  return e;
}

export interface NewLead {
  expertId: string;
  instanceId: string | null;
  phone: string | null;
  lid: string | null;
  name?: string | null;
  pushName?: string | null;
  source: 'whatsapp' | 'manual' | 'import' | 'equipe';
  stage: Stage;
  firstInboundAt?: Date | null;
  hotUntil?: Date | null;
  profile?: 'nunca_vendeu' | 'ja_vende' | null;
  resumeStage?: string | null;
  closedAt?: Date | null;
  optedOutAt?: Date | null;
  wonAt?: Date | null;
}

/** Cria o lead; se outro processo criou o mesmo contato ao mesmo tempo, devolve o existente. */
export async function createLead(db: Q, n: NewLead, actor: Actor, detail: string): Promise<{ lead: LeadRow; created: boolean }> {
  const jid = n.phone ? `${n.phone}@s.whatsapp.net` : null;
  const rows = await db<LeadRow[]>`
    insert into leads (expert_id, instance_id, phone, wa_jid, wa_lid, name, push_name, source, stage,
                       first_inbound_at, hot_until, profile, resume_stage, closed_at, opted_out_at, won_at)
    values (${n.expertId}, ${n.instanceId}, ${n.phone}, ${jid}, ${n.lid}, ${n.name ?? null}, ${n.pushName ?? null}, ${n.source}, ${n.stage},
            ${n.firstInboundAt ?? null}, ${n.hotUntil ?? null}, ${n.profile ?? null}, ${n.resumeStage ?? null}, ${n.closedAt ?? null},
            ${n.optedOutAt ?? null}, ${n.wonAt ?? null})
    on conflict do nothing
    returning *`;
  if (rows[0]) {
    await addEvent(db, rows[0].id, 'created', actor, { to: n.stage, detail });
    return { lead: rows[0], created: true };
  }
  const existing = await findLeadByContact(db, n.expertId, n.phone, n.lid);
  if (!existing) throw new Error('lead em conflito não encontrado');
  return { lead: existing, created: false };
}

export async function setStage(db: Q, lead: LeadRow, to: Stage, patch: Record<string, unknown>, actor: Actor, detail?: string): Promise<LeadRow> {
  const fields: Record<string, unknown> = { ...patch, updated_at: new Date() };
  const changed = to !== lead.stage;
  if (changed) {
    fields.stage = to;
    fields.stage_changed_at = new Date();
  }
  const [row] = await db<LeadRow[]>`update leads set ${db(fields as never)} where id = ${lead.id} returning *`;
  if (changed) await addEvent(db, lead.id, 'stage', actor, { from: lead.stage, to, detail: detail ?? null });
  else if (detail) await addEvent(db, lead.id, 'note', actor, { detail });
  return row!;
}

export async function cancelPendingRuns(db: Q, leadId: string, reason: string) {
  await db`
    update flow_runs set status = 'cancelled', skip_reason = ${reason}, finished_at = now()
    where lead_id = ${leadId} and status in ('scheduled', 'awaiting_approval')`;
}

const CLEAR_TRACK = { track: null, track_anchor: null, track_step: null, next_touch_at: null };
const CLOSE = { ...CLEAR_TRACK, hot_at: null, hot_reason: null };

/** Coloca o lead no próximo toque válido da trilha (pulando dias perdidos) ou fecha a trilha. */
export async function moveToStep(
  db: Q,
  s: Settings,
  lead: LeadRow,
  track: Track,
  anchor: string,
  step: number,
  now: Date,
  actor: Actor,
  skipReason = 'janela perdida',
): Promise<LeadRow> {
  const res = resolvePosition(track, anchor, step, now);
  for (const key of res.skipped) {
    await addEvent(db, lead.id, 'touch_skipped', actor, { detail: `${key.toUpperCase()} pulado (${skipReason})` });
  }
  if (!res.position) return endTrack(db, s, lead, track, now, actor);
  const stage = stageForTouch(track, res.position.key);
  const at = touchTime(res.position.dueDate, timing(s), jitterFor(lead.id, s.spreadMinutes), lead.last_outbound_at);
  return setStage(db, lead, stage, { track, track_anchor: anchor, track_step: res.position.step, next_touch_at: at, resume_stage: null }, actor);
}

export async function endTrack(db: Q, s: Settings, lead: LeadRow, track: Track, now: Date, actor: Actor): Promise<LeadRow> {
  if (track === 'reativacao') return moveToStep(db, s, lead, 'nutricao', localDate(now), 0, now, actor);
  const detail = track === 'nutricao' ? 'fim da nutrição: volta para a base' : 'fim da cadência (D7)';
  return setStage(db, lead, 'encerrado', { ...CLEAR_TRACK, resume_stage: null, closed_at: track === 'cadencia' ? now : (lead.closed_at ?? now) }, actor, detail);
}

export async function startCadence(db: Q, s: Settings, lead: LeadRow, anchor: string, now: Date, actor: Actor, patch: Record<string, unknown> = {}) {
  const base = Object.keys(patch).length ? await setStage(db, lead, lead.stage, patch, actor) : lead;
  return moveToStep(db, s, base, 'cadencia', anchor, 0, now, actor);
}

export async function toConversa(db: Q, lead: LeadRow, actor: Actor, detail = 'lead respondeu'): Promise<LeadRow> {
  await cancelPendingRuns(db, lead.id, 'lead respondeu');
  return setStage(
    db,
    lead,
    'conversa',
    { resume_stage: lead.stage, next_touch_at: null, estagio: lead.estagio === 'E4' ? 'E4' : 'E3' },
    actor,
    detail,
  );
}

/** Conversa parada volta para o toque em que estava (ou para a base, se não estava numa trilha). */
export async function resumeFromConversa(db: Q, s: Settings, lead: LeadRow, now: Date, actor: Actor): Promise<LeadRow> {
  if (lead.track && lead.track_anchor && lead.track_step !== null) {
    return moveToStep(db, s, lead, lead.track, lead.track_anchor, lead.track_step, now, actor);
  }
  return setStage(db, lead, 'encerrado', { ...CLEAR_TRACK, resume_stage: null, closed_at: lead.closed_at ?? now }, actor, 'conversa parada: volta para a base');
}

export async function queueMessage(db: Q, lead: LeadRow, text: string, origin: 'sistema' | 'ia', userId: string | null = null) {
  await db`
    insert into messages (lead_id, instance_id, direction, origin, type, body, status, sent_by, wa_timestamp)
    values (${lead.id}, ${lead.instance_id}, 'out', ${origin}, 'text', ${text}, 'queued', ${userId}, now())`;
}

export async function optOut(db: Q, s: Settings, lead: LeadRow, actor: Actor, detail: string, farewell: boolean): Promise<LeadRow> {
  await cancelPendingRuns(db, lead.id, 'pediu para sair');
  const l = await setStage(db, lead, 'fora', { ...CLOSE, opted_out_at: new Date() }, actor, detail);
  if (farewell && s.farewellEnabled && s.sendMode === 'live') await queueMessage(db, l, s.farewellText, 'sistema');
  return l;
}

export async function markWon(db: Q, lead: LeadRow, actor: Actor, detail: string): Promise<LeadRow> {
  await cancelPendingRuns(db, lead.id, 'comprou');
  return setStage(db, lead, 'ganho', { ...CLOSE, won_at: new Date() }, actor, detail);
}

/** Compra declarada (ou comprovante): a venda só vale depois de conferida na Applyfy. */
export async function purchaseAlert(db: Q, lead: LeadRow, what: string) {
  await raiseAlert(db, {
    kind: 'purchase',
    severity: 'info',
    title: `Lead ${what}: confirmar na Applyfy`,
    body: `${lead.name ?? lead.push_name ?? 'Sem nome'} · ${formatPhone(lead.phone)}`,
    leadId: lead.id,
    instanceId: lead.instance_id,
    dedupeKey: `purchase:${lead.id}`,
  });
}

export async function toAluno(db: Q, lead: LeadRow, actor: Actor, detail: string): Promise<LeadRow> {
  await cancelPendingRuns(db, lead.id, 'aluno ou suporte');
  return setStage(db, lead, 'aluno', { ...CLOSE }, actor, detail);
}

/** Família, amigo, fornecedor: sai do comercial e nada automático vai para ele. */
export async function toPessoal(db: Q, lead: LeadRow, actor: Actor, detail: string): Promise<LeadRow> {
  await cancelPendingRuns(db, lead.id, 'contato pessoal');
  await resolveAlerts(db, `hot:${lead.id}`);
  return setStage(db, lead, 'pessoal', { ...CLOSE }, actor, detail);
}

/**
 * Lead quente (quer pagar, pede uma pessoa, fala de pagamento): sobe na fila da Cibelly e ela recebe aviso.
 * Devolve null se o lead já estava marcado.
 */
export async function markHot(db: Q, lead: LeadRow, reason: string, actor: Actor, now: Date): Promise<LeadRow | null> {
  if (lead.hot_at || lead.stage === 'cibelly') return null;
  const [l] = await db<LeadRow[]>`
    update leads set hot_at = ${now}, hot_reason = ${reason.slice(0, 200)}, updated_at = now() where id = ${lead.id} returning *`;
  await addEvent(db, lead.id, 'hot', actor, { detail: `lead quente: ${reason}` });
  await raiseAlert(db, {
    kind: 'hot',
    severity: 'warn',
    title: `Lead quente para a Cibelly: ${lead.name ?? lead.push_name ?? formatPhone(lead.phone)}`,
    body: `${formatPhone(lead.phone)} · ${reason}`,
    leadId: lead.id,
    instanceId: lead.instance_id,
    dedupeKey: `hot:${lead.id}`,
  });
  return l!;
}

/** A Cibelly não pegou o lead quente a tempo: sai da fila quente e a IA volta a responder. */
export async function coolDown(db: Q, lead: LeadRow, actor: Actor, detail: string): Promise<LeadRow> {
  await resolveAlerts(db, `hot:${lead.id}`);
  const [l] = await db<LeadRow[]>`update leads set hot_at = null, hot_reason = null, updated_at = now() where id = ${lead.id} returning *`;
  await addEvent(db, lead.id, 'note', actor, { detail });
  return l!;
}

export async function takeCibelly(db: Q, lead: LeadRow, actor: Actor): Promise<LeadRow> {
  await cancelPendingRuns(db, lead.id, 'com a Cibelly');
  await resolveAlerts(db, `hot:${lead.id}`);
  return setStage(
    db,
    lead,
    'cibelly',
    { cibelly_at: new Date(), assigned_to: actor.userId ?? null, next_touch_at: null, resume_stage: lead.stage, hot_at: null, hot_reason: null },
    actor,
    `pegou o lead: ${actor.name}`,
  );
}

export async function release(db: Q, s: Settings, lead: LeadRow, now: Date, actor: Actor): Promise<LeadRow> {
  if (lead.track && lead.track_anchor && lead.track_step !== null) {
    return moveToStep(db, s, lead, lead.track, lead.track_anchor, lead.track_step, now, actor);
  }
  return startCadence(db, s, lead, d0AnchorFor(now), now, actor);
}

export async function markObjection(db: Q, s: Settings, lead: LeadRow, now: Date, actor: Actor): Promise<LeadRow> {
  await cancelPendingRuns(db, lead.id, 'objeção');
  const [withE4] = await db<LeadRow[]>`update leads set estagio = 'E4', updated_at = now() where id = ${lead.id} returning *`;
  await addEvent(db, lead.id, 'note', actor, { detail: 'objeção: vai para o D2 (Preço) hoje' });
  return moveToStep(db, s, withE4!, 'cadencia', objectionAnchor(localDate(now)), CADENCE_D2_STEP, now, actor);
}

export async function supportAlert(db: Q, lead: LeadRow, expert: ExpertRow, text: string | null) {
  if (!expert.support_alert) return;
  await raiseAlert(db, {
    kind: 'support',
    severity: 'warn',
    title: `Aluno/suporte no WhatsApp de vendas (${expert.name})`,
    body: `${lead.name ?? lead.push_name ?? 'Sem nome'} · ${formatPhone(lead.phone)}${text ? `\n"${text.slice(0, 300)}"` : ''}`,
    leadId: lead.id,
    instanceId: lead.instance_id,
    dedupeKey: `support:${lead.id}:${localDate(new Date())}`,
  });
}

/** Sinais claros no texto do lead: sair, compra declarada, suporte e perfil. */
export async function applySignals(db: Q, s: Settings, lead: LeadRow, expert: ExpertRow, text: string | null, actor: Actor): Promise<LeadRow> {
  if (!text || lead.stage === 'fora' || lead.stage === 'pessoal') return lead;
  const sig = detect(text);
  const quote = `"${text.slice(0, 80)}"`;
  if (sig.optOut) return optOut(db, s, lead, actor, `pediu para sair: ${quote}`, true);
  if (lead.stage === 'ganho' || lead.stage === 'aluno') {
    if (sig.support) await supportAlert(db, lead, expert, text);
    return lead;
  }
  if (sig.purchase) {
    const won = await markWon(db, lead, actor, `disse que comprou: ${quote}`);
    await purchaseAlert(db, won, 'disse que comprou');
    return won;
  }
  if (sig.support) {
    const l = await toAluno(db, lead, actor, `mensagem de aluno/suporte: ${quote}`);
    await supportAlert(db, l, expert, text);
    return l;
  }
  if (sig.profile && !lead.profile) {
    const [l] = await db<LeadRow[]>`update leads set profile = ${sig.profile}, updated_at = now() where id = ${lead.id} returning *`;
    await addEvent(db, lead.id, 'note', actor, { detail: `perfil: ${sig.profile === 'ja_vende' ? 'já vende' : 'nunca vendeu'}` });
    return l!;
  }
  return lead;
}

/** Resposta do lead tira da trilha automática e abre Conversa ativa. */
export async function onLeadReply(db: Q, lead: LeadRow, actor: Actor): Promise<LeadRow> {
  return REPLY_TO_CONVERSA.includes(lead.stage) ? toConversa(db, lead, actor) : lead;
}
