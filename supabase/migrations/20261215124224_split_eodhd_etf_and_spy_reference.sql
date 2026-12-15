alter table public.etf_monitors
  add column if not exists last_eod_checked_at timestamptz,
  add column if not exists eod_history_loaded_at timestamptz,
  add column if not exists eod_last_error text;

create table if not exists public.etf_market_reference (
  id smallint primary key default 1 check (id = 1),
  symbol text not null default 'SPY',
  exchange text not null default 'XNYS',
  currency text not null default 'USD',
  current_price numeric,
  ath_price numeric,
  last_checked_at timestamptz,
  data_status text not null default 'pending',
  last_error text,
  updated_at timestamptz not null default now()
);
alter table public.etf_market_reference enable row level security;
revoke all on public.etf_market_reference from anon, authenticated;
grant all on public.etf_market_reference to service_role;
insert into public.etf_market_reference (id, symbol, exchange, currency)
values (1, 'SPY', 'XNYS', 'USD')
on conflict (id) do nothing;

create table if not exists public.etf_eodhd_usage (
  usage_date date primary key,
  request_count integer not null default 0 check (request_count >= 0)
);
alter table public.etf_eodhd_usage enable row level security;
revoke all on public.etf_eodhd_usage from anon, authenticated;
grant all on public.etf_eodhd_usage to service_role;

create or replace function public.reserve_eodhd_call()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare reserved boolean := false;
begin
  insert into public.etf_eodhd_usage (usage_date, request_count)
  values ((now() at time zone 'UTC')::date, 1)
  on conflict (usage_date) do update
    set request_count = public.etf_eodhd_usage.request_count + 1
    where public.etf_eodhd_usage.request_count < 18
  returning true into reserved;
  return coalesce(reserved, false);
end;
$$;
revoke all on function public.reserve_eodhd_call() from public, anon, authenticated;
grant execute on function public.reserve_eodhd_call() to service_role;