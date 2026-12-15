alter table public.etf_market_reference
  drop constraint if exists etf_market_reference_id_check;

alter table public.etf_market_reference
  drop constraint if exists etf_market_reference_symbol_key;

alter table public.etf_market_reference
  add constraint etf_market_reference_symbol_key unique (symbol);

insert into public.etf_market_reference(id,symbol,exchange,currency,data_status)
values
  (1,'SPY','ARCX','USD','pending'),
  (2,'QQQ','XNMS','USD','pending'),
  (3,'URTH','ARCX','USD','pending')
on conflict(id) do update set
  symbol=excluded.symbol,
  exchange=excluded.exchange,
  currency=excluded.currency,
  updated_at=now();
