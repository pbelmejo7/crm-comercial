-- Agentes: etapa Pessoal, lead quente para a Cibelly, pausa da IA por lead e ritmo de disparo do Zapdata.

alter table leads drop constraint leads_stage_check;
alter table leads add constraint leads_stage_check check (stage in (
  'novo', 'atendimento', 'cibelly',
  'd0', 'd1', 'd2', 'd3', 'd5', 'd7', 'conversa',
  'encerrado', 'r1', 'r2', 'r3', 'r_fim', 'nutricao',
  'ganho', 'aluno', 'fora', 'pessoal'
));

alter table leads add column hot_at timestamptz;
alter table leads add column hot_reason text;
alter table leads add column ai_paused boolean not null default false;
create index leads_hot_idx on leads(hot_at) where hot_at is not null;

alter table instances alter column min_gap_seconds type double precision;
alter table instances alter column min_gap_seconds set default 3.5;
alter table instances alter column daily_cap set default 1000;
update instances set min_gap_seconds = 3.5 where min_gap_seconds = 30;
update instances set daily_cap = 1000 where daily_cap = 150;

update experts set ai_mode = 'suggest' where id = 'caua' and ai_mode = 'off';

-- Resumo diário também no WhatsApp nas duas primeiras semanas.
update settings
set value = value || jsonb_build_object('dailyReportWhatsappUntil', to_char((now() at time zone 'America/Sao_Paulo') + interval '14 days', 'YYYY-MM-DD'))
where key = 'app';
