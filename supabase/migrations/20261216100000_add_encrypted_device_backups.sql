create table if not exists public.etf_backups (
  lookup_hash text primary key,
  salt text not null,
  iv text not null,
  ciphertext text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.etf_backup_attempts (
  ip_hash text primary key,
  window_started_at timestamptz not null default now(),
  attempt_count integer not null default 0
);

alter table public.etf_backups enable row level security;
alter table public.etf_backup_attempts enable row level security;

revoke all on table public.etf_backups from anon, authenticated;
revoke all on table public.etf_backup_attempts from anon, authenticated;
