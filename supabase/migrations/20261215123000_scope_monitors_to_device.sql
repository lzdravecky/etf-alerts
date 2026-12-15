alter table public.etf_monitors add column if not exists owner_id uuid;
alter table public.etf_push_subscriptions add column if not exists owner_id uuid;
create index if not exists etf_monitors_owner_id_idx on public.etf_monitors(owner_id);
create index if not exists etf_push_subscriptions_owner_id_idx on public.etf_push_subscriptions(owner_id);

-- Include the XETRA trading session in the weekday monitoring window.
select cron.alter_job(1, schedule := '*/15 7-21 * * 1-5');
