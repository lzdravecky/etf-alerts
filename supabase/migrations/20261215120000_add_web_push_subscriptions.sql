create table if not exists public.etf_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.etf_push_subscriptions enable row level security;
revoke all on public.etf_push_subscriptions from anon, authenticated;
grant all on public.etf_push_subscriptions to service_role;

create or replace function public.get_etf_vapid_private_key()
returns text
language sql
security definer
set search_path = ''
as $$
  select decrypted_secret
  from vault.decrypted_secrets
  where name = 'etf_vapid_private_key'
  limit 1;
$$;

revoke all on function public.get_etf_vapid_private_key() from public, anon, authenticated;
grant execute on function public.get_etf_vapid_private_key() to service_role;