import { formatPhone } from '../domain/phone';
import type { LeadRow, RunRow } from '../services/types';

/** Formato que a tela recebe. Datas saem em ISO pelo JSON. */
export interface LeadCard {
  id: string;
  expertId: string;
  name: string;
  phone: string | null;
  phoneLabel: string;
  stage: string;
  stageChangedAt: Date;
  estagio: string | null;
  profile: string | null;
  variant: string | null;
  source: string;
  nextTouchAt: Date | null;
  hotUntil: Date | null;
  hotAt: Date | null;
  hotReason: string | null;
  aiPaused: boolean;
  lastMessageAt: Date | null;
  lastMessageDir: string | null;
  lastMessagePreview: string | null;
  unread: number;
  assignedTo: string | null;
  createdAt: Date;
}

export function leadName(l: Pick<LeadRow, 'name' | 'push_name' | 'phone'>): string {
  return l.name?.trim() || l.push_name?.trim() || formatPhone(l.phone) || 'Sem nome';
}

export function leadCard(l: LeadRow): LeadCard {
  return {
    id: l.id,
    expertId: l.expert_id,
    name: leadName(l),
    phone: l.phone,
    phoneLabel: formatPhone(l.phone) || (l.wa_lid ? 'número oculto (LID)' : ''),
    stage: l.stage,
    stageChangedAt: l.stage_changed_at,
    estagio: l.estagio,
    profile: l.profile,
    variant: l.variant,
    source: l.source,
    nextTouchAt: l.next_touch_at,
    hotUntil: l.hot_until,
    hotAt: l.hot_at,
    hotReason: l.hot_reason,
    aiPaused: l.ai_paused,
    lastMessageAt: l.last_message_at,
    lastMessageDir: l.last_message_dir,
    lastMessagePreview: l.last_message_preview,
    unread: l.unread_count,
    assignedTo: l.assigned_to,
    createdAt: l.created_at,
  };
}

export function leadDetail(l: LeadRow & { instance_label?: string | null; assigned_name?: string | null }) {
  return {
    ...leadCard(l),
    rawName: l.name,
    pushName: l.push_name,
    notes: l.notes,
    track: l.track,
    trackAnchor: l.track_anchor,
    trackStep: l.track_step,
    resumeStage: l.resume_stage,
    batchId: l.batch_id,
    firstInboundAt: l.first_inbound_at,
    lastInboundAt: l.last_inbound_at,
    lastOutboundAt: l.last_outbound_at,
    lastFlowAt: l.last_flow_at,
    closedAt: l.closed_at,
    wonAt: l.won_at,
    optedOutAt: l.opted_out_at,
    cibellyAt: l.cibelly_at,
    instanceId: l.instance_id,
    instanceLabel: l.instance_label ?? null,
    assignedName: l.assigned_name ?? null,
  };
}

export function runView(r: RunRow & { flow_code?: string; flow_name?: string; lead_name?: string | null; lead_push?: string | null; lead_phone?: string | null; expert_id?: string }) {
  return {
    id: r.id,
    leadId: r.lead_id,
    leadName: r.lead_name?.trim() || r.lead_push?.trim() || formatPhone(r.lead_phone ?? null) || 'Sem nome',
    leadPhone: formatPhone(r.lead_phone ?? null),
    expertId: r.expert_id ?? null,
    flowId: r.flow_id,
    flowCode: r.flow_code ?? null,
    flowName: r.flow_name ?? null,
    touch: r.touch,
    status: r.status,
    scheduledFor: r.scheduled_for,
    stepsSent: r.steps_sent,
    skipReason: r.skip_reason,
    lastError: r.last_error,
    approvedAt: r.approved_at,
    finishedAt: r.finished_at,
    createdAt: r.created_at,
  };
}
