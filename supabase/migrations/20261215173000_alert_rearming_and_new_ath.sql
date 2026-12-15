alter table public.etf_alert_levels
  add column if not exists initialized boolean not null default true;

alter table public.etf_monitors
  add column if not exists new_ath_at timestamptz;
