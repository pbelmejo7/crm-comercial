import type { Config } from '../config';
import type { Db } from '../db';
import type { Track } from '../domain/rules';
import type { Stage } from '../domain/stages';
import type { EvolutionApi } from '../evolution/client';

export interface Ctx {
  db: Db;
  evo: EvolutionApi;
  config: Config;
  now: () => Date;
}

export type SendMode = 'off' | 'approval' | 'live';

export interface LeadRow {
  id: string;
  expert_id: string;
  instance_id: string | null;
  phone: string | null;
  wa_jid: string | null;
  wa_lid: string | null;
  name: string | null;
  push_name: string | null;
  source: string;
  stage: Stage;
  stage_changed_at: Date;
  track: Track | null;
  track_anchor: string | null;
  track_step: number | null;
  next_touch_at: Date | null;
  resume_stage: string | null;
  profile: 'nunca_vendeu' | 'ja_vende' | null;
  estagio: 'E1' | 'E2' | 'E3' | 'E4' | null;
  batch_id: string | null;
  variant: 'A' | 'B' | 'C' | null;
  first_inbound_at: Date | null;
  last_inbound_at: Date | null;
  last_outbound_at: Date | null;
  last_flow_at: Date | null;
  last_message_at: Date | null;
  last_message_dir: 'in' | 'out' | null;
  last_message_preview: string | null;
  hot_until: Date | null;
  closed_at: Date | null;
  reactivated_at: Date | null;
  won_at: Date | null;
  opted_out_at: Date | null;
  cibelly_at: Date | null;
  hot_at: Date | null;
  hot_reason: string | null;
  ai_paused: boolean;
  assigned_to: string | null;
  unread_count: number;
  notes: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface InstanceRow {
  id: string;
  expert_id: string;
  label: string;
  phone: string | null;
  status: 'open' | 'connecting' | 'close';
  status_reason: string | null;
  status_changed_at: Date;
  qr_code: string | null;
  pairing_code: string | null;
  qr_updated_at: Date | null;
  sending_enabled: boolean;
  daily_cap: number;
  min_gap_seconds: number;
  last_send_at: Date | null;
  created_at: Date;
}

export interface FlowRow {
  id: string;
  expert_id: string;
  code: string;
  name: string;
  usage: string;
  recurring: boolean;
  edition: number;
  active: boolean;
  needs_review: boolean;
  updated_at: Date;
}

export interface FlowStepRow {
  id: string;
  flow_id: string;
  position: number;
  kind: 'text' | 'audio';
  body: string | null;
  audio_id: string | null;
  delay_seconds: number;
}

export interface RunRow {
  id: string;
  lead_id: string;
  flow_id: string;
  edition: number;
  instance_id: string | null;
  touch: string;
  touch_date: string;
  status: 'awaiting_approval' | 'scheduled' | 'sending' | 'sent' | 'skipped' | 'failed' | 'cancelled';
  scheduled_for: Date;
  steps_sent: number;
  attempts: number;
  last_error: string | null;
  skip_reason: string | null;
  approved_by: string | null;
  approved_at: Date | null;
  started_at: Date | null;
  finished_at: Date | null;
  created_by: string | null;
  created_at: Date;
}

export interface ExpertRow {
  id: string;
  name: string;
  sales_url: string;
  support_alert: boolean;
  ai_mode: 'off' | 'suggest' | 'auto';
  ai_prompt: string;
}

export interface Actor {
  name: string;
  userId?: string | null;
}

export const SYSTEM: Actor = { name: 'sistema' };
