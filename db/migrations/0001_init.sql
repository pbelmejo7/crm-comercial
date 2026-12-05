-- Esquema inicial do CRM comercial. Datas locais (America/Sao_Paulo) ficam em texto yyyy-mm-dd.

create table experts (
  id text primary key,
  name text not null,
  sales_url text not null,
  support_alert boolean not null default true,
  ai_mode text not null default 'off' check (ai_mode in ('off', 'suggest', 'auto')),
  ai_prompt text not null default '',
  created_at timestamptz not null default now()
);

create table users (
  id uuid primary key default gen_random_uuid(),
  username text not null unique,
  name text not null,
  role text not null check (role in ('admin', 'dono', 'comercial', 'suporte')),
  expert_id text references experts(id),
  password_hash text not null,
  must_change_password boolean not null default true,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);

create table sessions (
  token_hash text primary key,
  user_id uuid not null references users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index sessions_user_idx on sessions(user_id);

create table settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references users(id)
);

create table secrets (
  name text primary key,
  ciphertext text not null,
  hint text,
  updated_at timestamptz not null default now(),
  updated_by uuid references users(id)
);

create table instances (
  id text primary key,
  expert_id text not null references experts(id),
  label text not null,
  phone text,
  status text not null default 'close' check (status in ('open', 'connecting', 'close')),
  status_reason text,
  status_changed_at timestamptz not null default now(),
  qr_code text,
  pairing_code text,
  qr_updated_at timestamptz,
  sending_enabled boolean not null default false,
  daily_cap int not null default 150 check (daily_cap >= 0),
  min_gap_seconds int not null default 30 check (min_gap_seconds >= 0),
  last_send_at timestamptz,
  created_at timestamptz not null default now()
);

create table team_numbers (
  phone text primary key check (phone ~ '^[0-9]{8,15}$'),
  label text,
  created_at timestamptz not null default now()
);

create table customers (
  id uuid primary key default gen_random_uuid(),
  phone text check (phone ~ '^[0-9]{8,15}$'),
  email text,
  name text,
  expert_id text references experts(id),
  source text not null default 'manual' check (source in ('manual', 'import', 'applyfy')),
  purchased_at timestamptz,
  raw jsonb,
  created_at timestamptz not null default now()
);
create unique index customers_phone_uq on customers(phone) where phone is not null;
create unique index customers_email_uq on customers(lower(email)) where email is not null;

create table media (
  id uuid primary key default gen_random_uuid(),
  sha256 text not null unique,
  mime text not null,
  size int not null,
  filename text,
  data bytea not null,
  created_at timestamptz not null default now()
);

create table library_audios (
  id uuid primary key default gen_random_uuid(),
  expert_id text not null references experts(id),
  name text not null,
  media_id uuid not null references media(id),
  duration_seconds numeric,
  created_at timestamptz not null default now(),
  unique (expert_id, name)
);

create table flows (
  id uuid primary key default gen_random_uuid(),
  expert_id text not null references experts(id),
  code text not null check (code ~ '^[0-9]{2}$'),
  name text not null,
  usage text not null default '',
  recurring boolean not null default false,
  edition int not null default 1,
  active boolean not null default true,
  needs_review boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid references users(id),
  unique (expert_id, code)
);

create table flow_steps (
  id uuid primary key default gen_random_uuid(),
  flow_id uuid not null references flows(id) on delete cascade,
  position int not null,
  kind text not null check (kind in ('text', 'audio')),
  body text,
  audio_id uuid references library_audios(id),
  delay_seconds int not null default 4 check (delay_seconds between 0 and 120),
  unique (flow_id, position),
  check ((kind = 'text' and body is not null and length(trim(body)) > 0) or (kind = 'audio' and audio_id is not null))
);

create table variables (
  expert_id text not null references experts(id),
  key text not null,
  value text not null default '',
  updated_at timestamptz not null default now(),
  updated_by uuid references users(id),
  primary key (expert_id, key)
);

create table batches (
  id uuid primary key default gen_random_uuid(),
  expert_id text not null references experts(id),
  kind text not null check (kind in ('auto', 'manual')),
  segment text not null,
  size int not null,
  start_date text not null check (start_date ~ '^\d{4}-\d{2}-\d{2}$'),
  created_by uuid references users(id),
  created_at timestamptz not null default now()
);

create table leads (
  id uuid primary key default gen_random_uuid(),
  expert_id text not null references experts(id),
  instance_id text references instances(id),
  phone text check (phone ~ '^[0-9]{8,15}$'),
  wa_jid text,
  wa_lid text,
  name text,
  push_name text,
  source text not null default 'whatsapp' check (source in ('whatsapp', 'manual', 'import', 'equipe')),
  stage text not null check (stage in (
    'novo', 'atendimento', 'cibelly',
    'd0', 'd1', 'd2', 'd3', 'd5', 'd7', 'conversa',
    'encerrado', 'r1', 'r2', 'r3', 'r_fim', 'nutricao',
    'ganho', 'aluno', 'fora'
  )),
  stage_changed_at timestamptz not null default now(),
  track text check (track in ('cadencia', 'reativacao', 'nutricao')),
  track_anchor text check (track_anchor ~ '^\d{4}-\d{2}-\d{2}$'),
  track_step int,
  next_touch_at timestamptz,
  resume_stage text,
  profile text check (profile in ('nunca_vendeu', 'ja_vende')),
  estagio text check (estagio in ('E1', 'E2', 'E3', 'E4')),
  batch_id uuid references batches(id),
  variant text check (variant in ('A', 'B', 'C')),
  first_inbound_at timestamptz,
  last_inbound_at timestamptz,
  last_outbound_at timestamptz,
  last_flow_at timestamptz,
  last_message_at timestamptz,
  last_message_dir text check (last_message_dir in ('in', 'out')),
  last_message_preview text,
  hot_until timestamptz,
  closed_at timestamptz,
  reactivated_at timestamptz,
  won_at timestamptz,
  opted_out_at timestamptz,
  cibelly_at timestamptz,
  assigned_to uuid references users(id),
  unread_count int not null default 0,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (phone is not null or wa_lid is not null)
);
create unique index leads_expert_phone_uq on leads(expert_id, phone) where phone is not null;
create unique index leads_expert_lid_uq on leads(expert_id, wa_lid) where wa_lid is not null;
create index leads_stage_idx on leads(expert_id, stage);
create index leads_next_touch_idx on leads(next_touch_at) where next_touch_at is not null;
create index leads_last_message_idx on leads(last_message_at desc nulls last);

create table lead_events (
  id bigserial primary key,
  lead_id uuid not null references leads(id) on delete cascade,
  kind text not null,
  from_stage text,
  to_stage text,
  detail text,
  data jsonb,
  actor text not null,
  user_id uuid references users(id),
  created_at timestamptz not null default now()
);
create index lead_events_lead_idx on lead_events(lead_id, created_at desc);

create table flow_runs (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references leads(id) on delete cascade,
  flow_id uuid not null references flows(id),
  edition int not null default 0,
  instance_id text references instances(id),
  touch text not null,
  touch_date text not null check (touch_date ~ '^\d{4}-\d{2}-\d{2}$'),
  status text not null check (status in ('awaiting_approval', 'scheduled', 'sending', 'sent', 'skipped', 'failed', 'cancelled')),
  scheduled_for timestamptz not null,
  steps_sent int not null default 0,
  attempts int not null default 0,
  last_error text,
  skip_reason text,
  approved_by uuid references users(id),
  approved_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  unique (lead_id, flow_id, edition)
);
create index flow_runs_due_idx on flow_runs(status, scheduled_for);
create index flow_runs_lead_idx on flow_runs(lead_id);

create table messages (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid references leads(id) on delete cascade,
  instance_id text references instances(id),
  wa_id text,
  direction text not null check (direction in ('in', 'out')),
  origin text not null check (origin in ('lead', 'celular', 'crm', 'fluxo', 'ia', 'sistema')),
  type text not null,
  body text,
  media_id uuid references media(id),
  media_mime text,
  transcript text,
  transcript_status text check (transcript_status in ('pending', 'done', 'failed', 'skipped')),
  status text not null default 'sent',
  error text,
  run_id uuid references flow_runs(id) on delete set null,
  sent_by uuid references users(id),
  wa_timestamp timestamptz not null,
  ai_checked_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index messages_wa_uq on messages(instance_id, wa_id) where wa_id is not null;
create index messages_lead_idx on messages(lead_id, wa_timestamp);
create index messages_transcript_idx on messages(created_at) where transcript_status = 'pending';
create index messages_queued_idx on messages(created_at) where status = 'queued';
create index messages_ai_idx on messages(created_at) where direction = 'in' and ai_checked_at is null;

create table wa_events (
  id bigserial primary key,
  instance_id text,
  event text not null,
  dedupe_key text,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  process_after timestamptz not null default now(),
  processed_at timestamptz,
  attempts int not null default 0,
  error text
);
create unique index wa_events_dedupe_uq on wa_events(dedupe_key) where dedupe_key is not null;
create index wa_events_pending_idx on wa_events(process_after) where processed_at is null;

create table alerts (
  id bigserial primary key,
  kind text not null,
  severity text not null default 'warn' check (severity in ('info', 'warn', 'critical')),
  title text not null,
  body text,
  lead_id uuid references leads(id) on delete set null,
  instance_id text,
  dedupe_key text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references users(id),
  notified_at timestamptz
);
create unique index alerts_open_dedupe_uq on alerts(dedupe_key) where dedupe_key is not null and resolved_at is null;
create index alerts_open_idx on alerts(created_at desc) where resolved_at is null;

create table ai_suggestions (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references leads(id) on delete cascade,
  for_message_id uuid references messages(id) on delete cascade,
  text text not null,
  status text not null default 'pending' check (status in ('pending', 'sent', 'discarded', 'auto_sent', 'expired')),
  model text,
  created_at timestamptz not null default now(),
  decided_by uuid references users(id),
  decided_at timestamptz
);
create index ai_suggestions_lead_idx on ai_suggestions(lead_id, created_at desc);

create table ai_calls (
  id bigserial primary key,
  expert_id text references experts(id),
  purpose text not null,
  model text not null,
  tokens_in int,
  tokens_out int,
  cost_usd numeric,
  ok boolean not null,
  error text,
  created_at timestamptz not null default now()
);

create table reports (
  id bigserial primary key,
  kind text not null check (kind in ('daily', 'weekly', 'manual')),
  period_start timestamptz not null,
  period_end timestamptz not null,
  body text not null,
  data jsonb not null,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

create table webhook_inbox (
  id bigserial primary key,
  source text not null,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  result text
);

create table worker_state (
  job text primary key,
  last_run_at timestamptz,
  last_ok_at timestamptz,
  last_error text,
  last_result jsonb
);
